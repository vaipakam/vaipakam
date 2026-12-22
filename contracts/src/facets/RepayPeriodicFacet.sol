// src/facets/RepayPeriodicFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OracleFacet} from "./OracleFacet.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibGraceSale} from "../libraries/LibGraceSale.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {SwapToRepayIntentFacet} from "./SwapToRepayIntentFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibInterestPayment} from "../libraries/LibInterestPayment.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {VPFIDiscountFacet} from "./VPFIDiscountFacet.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibPartialRepay} from "../libraries/LibPartialRepay.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";

/**
 * @title RepayPeriodicFacet
 * @author Vaipakam Developer Team
 * @notice Periodic-interest settlement and NFT-rental daily auto-deduction
 *         for Vaipakam: fixed-rate, fixed-term lending and borrowing between users' own vaults.
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded, pausable.
 *
 *      Split out of {RepayFacet} (Issue #66 — EIP-170 runtime-size limit):
 *      this facet carries the permissionless NFT daily-deduction loop and
 *      the T-034 periodic-interest settlement cluster (including the
 *      collateral auto-liquidation path), keeping {RepayFacet}'s
 *      borrower-driven full/partial-repay surface under the 24,576-byte
 *      ceiling. This is a pure mechanical move — no business-logic change.
 *
 *      Entry points:
 *        {autoDeductDaily}        — permissionless daily deduction for NFT
 *                                   rentals (deducts one day's fee from the
 *                                   borrower's vaulted prepay).
 *        {previewPeriodicSettle}  — view: preview the next periodic-interest
 *                                   checkpoint result.
 *        {nextPeriodCheckpoint}   — view: upcoming-checkpoint timestamp.
 *        {previewPartialRepay}    — view: what a partial repayment would
 *                                   refuse or charge now (#3299).
 *        {settlePeriodicInterest} — permissionless settler: closes the
 *                                   current periodic-interest period,
 *                                   auto-liquidating collateral on shortfall.
 */
contract RepayPeriodicFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {

    /// @notice {previewPartialRepay}'s answer (#3299).
    /// @param refusal         The ABI-encoded error `repayPartial` would
    ///        raise now, or empty when it would go ahead.
    /// @param interestCharged ERC-20: the interest the payment charges (the
    ///        accrual not yet settled, plus `lateFee`). Rental: the fee for the
    ///        days paid, drawn from the prepaid amount.
    /// @param lateFee         ERC-20, past the due date: the late fee on the
    ///        principal retired, included in `interestCharged`.
    /// @param treasuryShare   The treasury's share of `interestCharged` BEFORE
    ///        any lender yield-fee discount (see `discountMayApply`).
    /// @param lenderShare     The lender position's share of `interestCharged`
    ///        before that discount; any open seller claims are paid from it
    ///        first.
    /// @param payerTotal      What leaves the payer: ERC-20, `partialAmount +
    ///        interestCharged` from the paying wallet; rental, the fee from the
    ///        renter's prepaid amount. A discount only moves part of the
    ///        treasury share to the lender side, so it never changes this.
    /// @param remainingAfter  ERC-20: the principal left. Rental: the days left.
    /// @param discountMayApply True when the treasury share is not zero and the
    ///        lender position's holder (or the loan's stamp) qualifies for a
    ///        yield-fee discount; the size is resolved at payment, from the
    ///        holder's standing then.
    struct PartialRepayPreview {
        bytes refusal;
        uint256 interestCharged;
        uint256 lateFee;
        uint256 treasuryShare;
        uint256 lenderShare;
        uint256 payerTotal;
        uint256 remainingAfter;
        bool discountMayApply;
    }

    /// @notice Emitted when auto daily deduct is triggered for an NFT rental.
    /// @param loanId The ID of the loan.
    /// @param dayFeeDeducted The daily fee deducted.
    /// @custom:event-category state-change/loan-mutation
    event AutoDailyDeducted(uint256 indexed loanId, uint256 dayFeeDeducted);

    // ─── T-034 Periodic Interest Payment events ───────────────────────────

    /// @notice Emitted when a period checkpoint advances cleanly — either
    ///         the borrower's voluntary repayments covered the period's
    ///         interest in full (just-stamp) or
    ///         {settlePeriodicInterest} was called with no shortfall.
    ///         No collateral was sold; no settler bonus was paid.
    /// @param loanId The loan whose checkpoint advanced.
    /// @param periodEndAt Timestamp of the period boundary that closed
    ///        (`lastPeriodicInterestSettledAt` BEFORE the advance).
    /// @param expected The interest owed through the boundary
    ///        ({LibPeriodicInterest.periodOwed}).
    /// @param paidByBorrower The settled interest toward it: all of it, as a
    ///        period closes here only when nothing is short (#3779).
    /// @param settler `msg.sender` of the call that triggered the
    ///        advance — borrower (via `repayPartial` fold), permissionless
    ///        bot (via `settlePeriodicInterest`), or anyone else.
    /// @custom:event-category state-change/loan-mutation
    event PeriodicInterestSettled(
        uint256 indexed loanId,
        uint256 periodEndAt,
        uint256 expected,
        uint256 paidByBorrower,
        address indexed settler
    );

    /// @notice Emitted when {settlePeriodicInterest} sold collateral to
    ///         cover a period's shortfall. The sale is sized to need and
    ///         divided by the shared forced-sale rule ({ForcedSaleFacet},
    ///         which also emits {ForcedSaleFacet.ForcedSaleSettled} with the
    ///         need, the proceeds and whether the sale was covered): keeper
    ///         bonus first, the lender at most the shortfall, the handling fee
    ///         subordinated to the lender, the rest to the borrower.
    /// @param loanId The loan whose collateral was partially sold.
    /// @param periodEndAt Timestamp of the period boundary that closed.
    /// @param shortfall The interest shortfall that triggered the sale.
    /// @param collateralSold Collateral withdrawn from the borrower's vault
    ///        and sold.
    /// @param lenderProceeds What the lender received (or was held for a
    ///        frozen lender holder) as the period's interest, at most the
    ///        shortfall. Below the shortfall only when the sale could not
    ///        cover it; the difference stays owed.
    /// @param settlerBonus Lending-asset amount paid to `msg.sender` as the
    ///        execution-quality incentive (at most 3% of the shortfall).
    /// @param treasuryShare Handling fee to the treasury (2% of the
    ///        shortfall, subordinated to the lender).
    /// @param borrowerExtra What the sale raised above the lender's
    ///        interest and the charges, held in the stored borrower's vault
    ///        for the borrower-position holder's claim (#3629).
    /// @param settler `msg.sender` of the settle call.
    /// @custom:event-category state-change/loan-mutation
    event PeriodicInterestAutoLiquidated(
        uint256 indexed loanId,
        uint256 periodEndAt,
        uint256 shortfall,
        uint256 collateralSold,
        uint256 lenderProceeds,
        uint256 settlerBonus,
        uint256 treasuryShare,
        uint256 borrowerExtra,
        address indexed settler
    );

    // Facet-specific errors (shared errors inherited from IVaipakamErrors).
    // `InsufficientPrepay` is intentionally declared in BOTH RepayFacet and
    // RepayPeriodicFacet — each facet reverts it independently and Solidity
    // permits duplicate error declarations across contracts.
    error InsufficientPrepay();
    error NotDailyYet();
    error NotNFTRental();
    /// @notice #3132 — every agreed rental day is already paid (by daily
    ///         deductions or a rental partial). Time past the term is the
    ///         rental late fee, settled at close, never an extra rental day.
    error RentalTermFullyDeducted(uint256 loanId);
    /// @notice #3132 — the rental's deduction clock (`lastDeductTime`) is
    ///         behind its start. Consumed days read 0 on such a record, so a
    ///         deduction would charge a day without counting it.
    error RentalClockBehindStart(uint256 loanId, uint256 lastDeductTime, uint256 startTime);
    /// @notice #3779 — {payInterest} is for a loan of an ERC-20. A rental's
    ///         fees come from the renter's own prepaid amount.
    error InterestPaymentNotErc20Loan();
    /// @notice #3779 — the loan has no interest accrued and unsettled now.
    error NothingOwed(uint256 loanId);
    /// @notice #3779 — the loan is past its repayment window.
    error RepaymentPastGracePeriod();
    /// @notice #3779 — a payment of less than the whole interest so far must
    ///         be at least the asset's smallest part payment.
    error InterestPaymentBelowFloor(uint256 amount, uint256 floor);

    /// @notice #3779 — `amount` of the interest accrued on `loanId` was paid
    ///         from `payer`'s wallet, without touching principal. The lender,
    ///         seller and treasury split is in
    ///         `LibInterestPayment.InterestPaymentBooked` in the same
    ///         transaction.
    /// @param owedBefore   The interest accrued and unsettled just before.
    /// @param periodClosed True when the payment closed the loan's interest
    ///                     period.
    /// @custom:event-category state-change/loan-mutation
    event InterestPaidFromWallet(
        uint256 indexed loanId,
        address indexed payer,
        uint256 amount,
        uint256 owedBefore,
        bool periodClosed
    );

    /**
     * @notice Permissionless auto deduct for NFT rental daily fee.
     * @dev Callable by anyone after each day (checks lastDeductTime + 1 day <= now).
     *      Deducts one day's fee from prepay and splits it between the
     *      lender and the treasury at the loan's snapshotted treasury rate.
     *      Advances lastDeductTime by one day and reduces prepayAmount by the
     *      fee; `durationDays` is the immutable term and is never reduced
     *      (#1188). Charges only an AGREED day (#3132): it refuses once every
     *      term day is consumed (`RentalTermFullyDeducted`) and refuses a
     *      record whose deduction clock is behind its start
     *      (`RentalClockBehindStart`), on which a charged day would not count.
     *      If insufficient prepay, reverts (default via DefaultedFacet).
     *      No incentive yet (Phase 2: Small bounty from treasury).
     *      Reverts if not NFT or not daily yet.
     *      Emits AutoDailyDeducted.
     * @param loanId The NFT rental loan ID.
     */
    function autoDeductDaily(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active)
            revert InvalidLoanStatus();
        if (loan.assetType == LibVaipakam.AssetType.ERC20) revert NotNFTRental();

        // #3132 — charge only a day the terms provide, and only on a clock
        // that counts it. Both read the one consumed-days rule
        // (`LibVaipakam.consumedRentalDays` / `remainingRentalDays`), which
        // reads a clock behind its start as nothing consumed: on such a
        // record a deduction would charge a day and leave the count at 0.
        if (loan.lastDeductTime < loan.startTime)
            revert RentalClockBehindStart(loanId, loan.lastDeductTime, loan.startTime);
        if (LibVaipakam.remainingRentalDays(loan) == 0) revert RentalTermFullyDeducted(loanId);

        if (block.timestamp < loan.lastDeductTime + LibVaipakam.ONE_DAY)
            revert NotDailyYet();

        uint256 dayFee = loan.principal; // Daily rental fee
        if (dayFee > loan.prepayAmount) revert InsufficientPrepay();

        (uint256 treasuryShare, uint256 lenderShare) = LibEntitlement.splitTreasury(
            loan,
            dayFee
        );

        // #1383 — honor the lender Full/hold discount (§F2 / #1354) for the
        // CURRENT lender-NFT holder (the periodic payout already routes to
        // `ownerOf(lenderTokenId)`, not the stale `loan.lender`). Resolved via
        // the `VPFIDiscountFacet` host so the delivery bytecode stays off this
        // facet; the shift is treasury→lender. Dark until `feeEntitlementEnabled`.
        // Gated on an INLINED eligibility read so the ineligible/dark case never
        // routes to the host (no cross-facet dependency for unstamped loans).
        if (treasuryShare > 0) {
            address settlingLender = LibPositionNFT.ownerOf(loan.lenderTokenId);
            if (LibVPFIDiscount.lenderYieldFeeEligible(loan, settlingLender)) {
                bytes memory ret = LibFacet.crossFacetCallReturn(
                    abi.encodeWithSelector(
                        VPFIDiscountFacet.resolveLenderYieldFeeFor.selector,
                        loanId,
                        settlingLender,
                        dayFee,
                        treasuryShare
                    ),
                    bytes4(0)
                );
                (uint256 lenderExtra, uint256 newTreasury, ) =
                    abi.decode(ret, (uint256, uint256, uint256));
                if (lenderExtra > 0) {
                    lenderShare += lenderExtra;
                    treasuryShare = newTreasury;
                }
            }
        }

        // #569 D-1 (2026-06-13) — NFT rentals carry no collateral lien
        // (D-2 forbids VPFI as a rental prepay asset, so the prepay pool
        // has no side-door drain to protect against). No decrement here.

        // #3629 — the daily rental fee moves from the renter's prepay vault
        // into the STORED `loan.lender`'s vault, held for the lender position
        // (whoever holds the lender token claims it, #654), never paid to a
        // wallet. The host arms the from-side move-out exemption so a renter
        // flagged after init can still be serviced (Tier-2 stays open).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                SettlementLegFacet.holdLenderFromVaultOrPark.selector,
                // #3268 — rent pays no principal.
                LibVaipakam.LegTerms(
                    loanId, loan.lenderTokenId, LibVaipakam.LegPurpose.Repayment, loan.prepayAsset, lenderShare, 0
                ),
                loan.borrower,
                OutflowReason.RENTAL
            ),
            bytes4(0)
        );

        // #1383 — a yield-fee discount can drive `treasuryShare` to 0 on the
        // VPFI-payment path; the fee leg skips a zero amount. #2440 — the
        // treasury accrues what reached it.
        LibFacet.treasuryShareOrPark(1, loan.borrower, loan.prepayAsset, treasuryShare); // #3396

        // Pass-2 D1 (#1188) — do NOT decrement `durationDays`. The term tuple
        // (`startTime + durationDays`) is the FIXED maturity every default/
        // grace/preclose consumer relies on; shrinking it pulled maturity +
        // grace earlier each day (mid-term permissionless default + repay-brick
        // on a fully-serviced rental). Consumed days are tracked by
        // `lastDeductTime` (advanced below); remaining = `remainingRentalDays`.
        unchecked {
            loan.prepayAmount -= dayFee;
            loan.lastDeductTime += LibVaipakam.ONE_DAY;
        }

        // Update renter expires. #893 join: with `durationDays` now immutable
        // this is the origination maturity, so the renter holds the NFT for
        // the full agreed term instead of an earlier-shrinking expiry. It is
        // the ORIGINAL maturity, not the pause-moved one (#668 / #935, Codex
        // #2809 r2): rent, like interest, is charged by elapsed day, pause
        // included, so the prepaid days are used up on the original
        // schedule and the deduction below closes the rental then. The pause
        // credit moves only the late-fee and default deadlines.
        uint64 newExpires = uint64(LibLoanClock.originalMaturity(loan));
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaultFactoryFacet.vaultSetRentalUser.selector,
                loan.id,
                // The borrower position's holder, as at origination (#3744):
                // never the funding creator once the token has moved.
                LibPositionNFT.ownerOf(loan.borrowerTokenId),
                newExpires
            ),
            NFTRenterUpdateFailed.selector
        );

        // Pass-2 D1 (#1188) — `durationDays` is now IMMUTABLE (the fixed term),
        // so full consumption is signalled by `remainingRentalDays == 0` (which
        // reaches 0 exactly when `lastDeductTime` has advanced across the whole
        // term), not by the term counter hitting 0.
        if (LibVaipakam.remainingRentalDays(loan) == 0) {
            // All rental fees have been deducted. Remaining prepay is just the buffer.
            // Lender gets the full rental (already deducted daily via this function).
            // The lender's claim for accumulated daily deductions is already in vault.
            // Record a zero-amount lender claim so ClaimFacet can still return the NFT.
            LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
                asset: loan.prepayAsset,
                amount: 0,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            }));

            // Borrower gets buffer refund (stays in borrower's vault)
            s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
                asset: loan.prepayAsset,
                amount: loan.bufferAmount,
                assetType: LibVaipakam.AssetType.ERC20,
                tokenId: 0,
                quantity: 0,
                claimed: false
            });

            // #998 S10 (#1006 / #1132) — this terminal writes a borrower buffer
            // claim (and the zero-amount lender claim) that are released LATER by
            // `claimAsBorrower` / `claimAsLender`. Both current position holders'
            // fail-closed frozen-claimant markers are recorded centrally at the
            // `Repaid` transition below (via `EncumbranceMutateFacet.terminalize`). Position
            // NFTs are not burned on this path (status-only update below), so
            // `ownerOf` still resolves both holders.

            // Three best-effort cleanup calls below. Each writes to the
            // same `ok` local, which Slither flags as `write-after-write`.
            // The reuse is intentional: every cleanup is non-critical
            // (the inline comments mark them so), independent of the
            // others, and the loan still transitions to Repaid at the
            // end of the block regardless of cleanup outcome. The two
            // `ok; // discard` no-op statements are Solidity-side hints
            // (silence unused-variable warnings) — they don't gate
            // anything. If any one of these cleanups becomes
            // load-bearing in future, replace the shared `ok` with
            // per-call locals and lift this comment.

            // Reset renter (non-critical — renter may have already expired)
            (bool ok, ) = address(this).call(
                abi.encodeWithSelector(
                    VaultFactoryFacet.vaultSetRentalUser.selector,
                    loan.id,
                    address(0),
                    0
                )
            );
            ok; // discard

            // Update NFTs to Loan Repaid (non-critical)
            // slither-disable-next-line write-after-write
            (ok, ) = address(this).call(
                abi.encodeWithSelector(
                    VaipakamNFTFacet.updateNFTStatus.selector,
                    loan.lenderTokenId,
                    loanId,
                    LibVaipakam.LoanPositionStatus.LoanRepaid
                )
            );
            // slither-disable-next-line write-after-write
            (ok, ) = address(this).call(
                abi.encodeWithSelector(
                    VaipakamNFTFacet.updateNFTStatus.selector,
                    loan.borrowerTokenId,
                    loanId,
                    LibVaipakam.LoanPositionStatus.LoanRepaid
                )
            );
            ok; // silence unused warning

            // #1132 (S10 central enforcement) — route through the
            // `EncumbranceMutateFacet.terminalize` host so the validated Active→Repaid
            // transition AND both holders' fail-closed frozen-claimant markers
            // land in one place (the standalone register above was folded here).
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    EncumbranceMutateFacet.terminalize.selector,
                    loanId,
                    LibVaipakam.LoanStatus.Active,
                    LibVaipakam.LoanStatus.Repaid
                ),
                bytes4(0)
            );

            // #1067 — DURABLE terminal reward close: full daily-deduction
            // repayment is a proper close, so shrink both reward entries'
            // active windows to today and re-anchor each open side to the
            // live NFT holder here. Stamping it at the terminal is the one
            // item no status fallback can cover (a later ClaimFacet burn
            // would drop the status-derived close). `borrowerClean = true`
            // (proper close — borrower keeps its reward). Bubbling (#2739):
            // a terminal transition closes its reward entry or reverts.
            LibFacet.crossFacetCall(
                abi.encodeWithSelector(
                    InteractionRewardsFacet.terminalRewardClose.selector,
                    loanId,
                    true
                ),
                RewardHookCallFailed.selector
            );
        }

        emit AutoDailyDeducted(loanId, dayFee);
    }

    // ─── T-034 — Periodic Interest Payment views ──────────────────────────

    /// @notice Preview the result of `settlePeriodicInterest(loanId)` at
    ///         the current block. Used by the loan-detail "Next interest
    ///         checkpoint" countdown card and by settler bots before
    ///         submitting a tx. Pure read; no state changes.
    /// @param loanId The loan to inspect.
    /// @return cadence The on-chain cadence enum value (0 = None).
    /// @return periodEndAt Timestamp of the next/current period boundary
    ///         (`lastPeriodicInterestSettledAt + intervalDays * 1 days`).
    ///         Zero when cadence is None.
    /// @return graceEndsAt `periodEndAt + gracePeriod(intervalDays)`,
    ///         moved to the end of the latest sequencer outage's recovery
    ///         window when it falls inside it (#4455): the earliest moment
    ///         a permissionless settler call is allowed. Zero when cadence
    ///         is None.
    /// @return expected The interest this period itself accrues
    ///         ({LibPeriodicInterest.periodFigures}, #3779): not what earlier
    ///         periods accrued.
    /// @return paidByBorrower What has been paid toward this period, at most
    ///         `expected`: payments that covered earlier periods are not
    ///         counted here.
    /// @return shortfall What is owed by the boundary
    ///         ({LibPeriodicInterest.periodShortfall}): `expected -
    ///         paidByBorrower`, plus any earlier period of the segment still
    ///         short.
    /// @return canSettleNow True iff `block.timestamp >= graceEndsAt`
    ///         AND the loan is `Active` AND cadence is non-None — i.e.
    ///         a permissionless settler call would clear the
    ///         {PeriodicSettleNotDue} guard right now.
    function previewPeriodicSettle(uint256 loanId)
        external
        view
        returns (
            uint8 cadence,
            uint256 periodEndAt,
            uint256 graceEndsAt,
            uint256 expected,
            uint256 paidByBorrower,
            uint256 shortfall,
            bool canSettleNow
        )
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        cadence = uint8(loan.periodicInterestCadence);
        if (cadence == 0) {
            return (0, 0, 0, 0, 0, 0, false);
        }
        periodEndAt = LibPeriodicInterest.periodEndAt(loan);
        graceEndsAt = LibPeriodicInterest.settleAllowedFromAt(loan);
        (expected, paidByBorrower, shortfall) = LibPeriodicInterest.periodFigures(
            loan,
            LibPeriodicInterest.periodStartAt(loan),
            periodEndAt
        );
        canSettleNow =
            loan.status == LibVaipakam.LoanStatus.Active &&
            block.timestamp >= graceEndsAt;
    }

    /// @notice What `RepayFacet.repayPartial(loanId, partialAmount)` would do
    ///         now (#3299): whether it refuses, and if not what it charges and
    ///         where the charge goes.
    /// @dev    The refusals and the charge are {LibPartialRepay}'s, the rule
    ///         the entry acts on, so the two cannot disagree. Checked here in
    ///         the entry's order: a live swap-to-repay commit
    ///         (`IntentPending`), a live refinance request
    ///         (`RefinanceRequestOpen`), then the loan-level refusals, then,
    ///         for a rental, the holder-step guard's (#4211: a lock, or a
    ///         borrower side newly held).
    ///         NOT covered, and stated so: who may pay (the entry checks the
    ///         caller: an ERC-20 payer not on the lender's side, a rental's
    ///         renter), the payer's balance and approval, the health-factor
    ///         monotonicity gate, and which periodic-interest periods the
    ///         payment closes (the entry closes every covered period inline).
    /// @param  loanId        The loan.
    /// @param  partialAmount The principal (ERC-20) or the days (rental) the
    ///         payment would retire.
    /// @return p The preview; `p.refusal` is the ABI-encoded error the entry
    ///         would raise, empty when none, and every figure is zero when it
    ///         is not empty.
    function previewPartialRepay(uint256 loanId, uint256 partialAmount)
        external
        view
        returns (PartialRepayPreview memory p)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // #3334 — the entry takes an order by anyone down rather than refuse.
        if (LibGraceSale.intentBlocksRepay(loanId)) {
            p.refusal = abi.encodeWithSelector(IntentPending.selector, loanId);
            return p;
        }
        uint256 requestId = LibRefinanceRequest.live(loanId);
        if (requestId != 0) {
            p.refusal = abi.encodeWithSelector(RefinanceRequestOpen.selector, loanId, requestId);
            return p;
        }
        p.refusal = LibPartialRepay.encoded(LibPartialRepay.refusal(loan, partialAmount));
        if (p.refusal.length != 0) return p;
        // #4211 — rent paid ahead moves the lender's share out of the stored
        // renter's vault at the holder's choice, so the holder-step guard
        // judges it: refused under a lock, waiting while newly held.
        if (loan.assetType != LibVaipakam.AssetType.ERC20) {
            p.refusal = LibHolderStepGuard.refusal(loanId, loan.borrower);
            if (p.refusal.length != 0) return p;
        }
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            (, p.interestCharged, p.lateFee) = LibPartialRepay.erc20Charge(loan, partialAmount);
            p.payerTotal = partialAmount + p.interestCharged;
            p.remainingAfter = loan.principal - partialAmount;
        } else {
            p.interestCharged = loan.principal * partialAmount;
            p.payerTotal = p.interestCharged;
            p.remainingAfter = LibVaipakam.remainingRentalDays(loan) - partialAmount;
        }
        (p.treasuryShare, p.lenderShare) = LibEntitlement.splitTreasury(loan, p.interestCharged);
        p.discountMayApply =
            p.treasuryShare != 0 &&
            LibVPFIDiscount.lenderYieldFeeEligible(loan, LibPositionNFT.ownerOf(loan.lenderTokenId));
    }

    /// @notice Convenience view returning ONLY the upcoming-checkpoint
    ///         timestamp. Returns zero when the loan has no cadence.
    function nextPeriodCheckpoint(uint256 loanId)
        external
        view
        returns (uint256)
    {
        return LibPeriodicInterest.periodEndAt(
            LibVaipakam.storageSlot().loans[loanId]
        );
    }

    // ─── #3779 — the interest so far, from a wallet ───────────────────────

    /// @notice Pay interest accrued on an open ERC-20 loan, at any time inside
    ///         its repayment window, from the caller's wallet. Pays
    ///         `min(maxAmount, interest accrued and not yet settled)`, never
    ///         more, so interest that has not accrued is never taken in
    ///         advance; the wallet approves exactly `maxAmount`.
    /// @dev    Anyone who is not on the lender's side may pay. The holder of
    ///         the borrower position (or its manager) is never refused; any
    ///         other payer is screened like a new deposit. No agreement to
    ///         part repayment is needed: interest is not principal, so the
    ///         principal, term, rate, due date and collateral are untouched.
    ///         The payment is booked by the one interest booking the periodic
    ///         sale and the reserve instruction share ({LibInterestPayment}),
    ///         so it counts as settled on the loan once, and every interest
    ///         period that is over and now has nothing short closes inline
    ///         ({LibPeriodicInterest.closeCoveredPeriods}). Refused while a swap order commit is live on the
    ///         loan; a live refinance request does not refuse it, since the
    ///         refinance settlement sizes its payoff at settlement time. Open
    ///         during a global pause, as a part repayment is.
    /// @param  maxAmount The most the caller will pay.
    /// @return paid      What was paid.
    function payInterest(uint256 loanId, uint256 maxAmount)
        external
        nonReentrant
        returns (uint256 paid)
    {
        // #3334 — a keeper-posted grace-period sale at the floor is torn down
        // by a repayment or cure; any other live order still refuses.
        LibGraceSale.clearAnyoneOrderOrRequireNoIntent(loanId);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert LoanNotActive();
        if (loan.assetType != LibVaipakam.AssetType.ERC20) revert InterestPaymentNotErc20Loan();
        LibAuth.requireRepaymentPayer(loan, msg.sender);
        if (block.timestamp > LibLoanClock.graceEnd(loan)) revert RepaymentPastGracePeriod();

        (uint256 owed, ) = LibEntitlement.splitSettledInterest(
            loan, LibEntitlement.accruedInterestToTime(loan, block.timestamp)
        );
        if (owed == 0) revert NothingOwed(loanId);
        paid = maxAmount < owed ? maxAmount : owed;
        if (paid < owed) {
            // Less than the whole interest so far: at least the asset's
            // smallest part payment, the floor a part repayment uses.
            uint256 floor = (loan.principal *
                LibVaipakam.storageSlot().assetRiskParams[loan.principalAsset].minPartialBps) /
                LibVaipakam.BASIS_POINTS;
            if (paid == 0 || paid < floor) revert InterestPaymentBelowFloor(paid, floor);
        }

        address asset = loan.principalAsset;
        LibDelivery.pullExact(asset, msg.sender, address(this), paid);
        (, uint256 settled) = LibInterestPayment.book(
            loanId, paid, paid, LibInterestPayment.SOURCE_WALLET, msg.sender
        );
        // Credited only with interest that arrived: a lender delivery that
        // arrives short undoes the payment.
        if (settled != paid) revert TokenDeliveryShort(asset, paid, settled);
        // Every period that is over and now has nothing short closes.
        emit InterestPaidFromWallet(
            loanId, msg.sender, paid, owed, LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true) != 0
        );
    }

    // ─── T-034 — settlePeriodicInterest entry point ───────────────────────

    /// @notice #3681 — the one host of {LibInterestPayment.book}: book
    ///         `recovered` of `gross` interest, already in the Diamond, as paid
    ///         on the open loan `loanId` (treasury share, lender side with
    ///         sellers first, settled interest). Reached by self-call from the
    ///         periodic forced sale (`ForcedSaleFacet`) and the "pay my
    ///         interest" standing instruction (`StandingInstructionFacet`);
    ///         each closes the period its own way, once.
    function bookInterestPayment(uint256 loanId, uint256 gross, uint256 recovered, uint8 source, address parkIn)
        external
        returns (uint256 lenderPaid, uint256 settled)
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        return LibInterestPayment.book(loanId, gross, recovered, source, parkIn);
    }

    /// @notice Permissionless settler. Closes the loan's current
    ///         periodic-interest period, advancing
    ///         `lastPeriodicInterestSettledAt` by exactly one cadence
    ///         interval. Two paths:
    ///
    ///         **Just-stamp** (shortfall == 0): borrower's voluntary
    ///         repayments already covered the period's expected
    ///         interest. Caller pays gas only — no settler bonus, no
    ///         collateral sale. Anyone may call; in practice the
    ///         borrower self-calls or the watcher batches it.
    ///
    ///         **Auto-liquidate** (shortfall > 0): caller-supplied swap
    ///         try-list sells just enough collateral to cover the
    ///         shortfall. Mirrors the existing HF-liquidation split:
    ///         settler bonus = `max(0, slippageCap - realizedSlippage)`,
    ///         capped at 3%; treasury 2% handling fee; lender gets the
    ///         rest. See docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md
    ///         §4.3.
    ///
    ///         Reverts {PeriodicSettleNotDue} before the period boundary
    ///         + grace window. Reverts {PeriodicInterestDisabled} when
    ///         the master kill-switch is off. Reverts
    ///         {PeriodicSettleSwapPathRequired} when shortfall > 0 but
    ///         caller passed empty `adapterCalls`. Reverts
    ///         {PeriodicSettleSwapFailed} when every swap adapter
    ///         reverts (settler retries with fresh quote).
    /// @param loanId Loan whose period is closing.
    /// @param sellAmount The collateral amount the try-list's quotes were
    ///        built for. Ignored on the just-stamp path. On auto-liquidate it
    ///        must lie between `previewForcedSale(loanId, PeriodicSettlement)`'s
    ///        `sell` and `maxSell` at the block it settles in, else the call
    ///        reverts `ForcedSaleQuoteOutOfRange` and nothing moves.
    /// @param adapterCalls Caller-ranked swap try-list. Ignored on the
    ///        just-stamp path; required (non-empty) on auto-liquidate.
    function settlePeriodicInterest(
        uint256 loanId,
        uint256 sellAmount,
        LibSwap.AdapterCall[] calldata adapterCalls
    ) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ProtocolConfig storage cfg = s.protocolCfg;
        if (!cfg.periodicInterestEnabled) {
            revert IVaipakamErrors.PeriodicInterestDisabled();
        }
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active)
            revert IVaipakamErrors.PeriodicSettleNotApplicable(loanId);
        if (loan.periodicInterestCadence == LibVaipakam.PeriodicInterestCadence.None)
            revert IVaipakamErrors.PeriodicSettleNotApplicable(loanId);
        uint256 graceEndsAt = LibPeriodicInterest.settleAllowedFromAt(loan);
        if (block.timestamp < graceEndsAt) {
            revert IVaipakamErrors.PeriodicSettleNotDue(
                loanId,
                LibPeriodicInterest.periodEndAt(loan),
                graceEndsAt
            );
        }
        // Tier-1 sanctions gate. Settler may receive a value bonus on
        // the auto-liquidate path; mirror the {triggerLiquidation}
        // policy.
        LibVaipakam._assertNotSanctioned(msg.sender);

        uint256 boundary = LibPeriodicInterest.periodEndAt(loan);
        uint256 shortfall = LibPeriodicInterest.periodShortfall(loan, boundary);

        if (shortfall == 0) {
            // ── Just-stamp path ────────────────────────────────────────────
            // #3779 — the one close rule: this period and every later one
            // that is over and has nothing short.
            LibPeriodicInterest.closeCoveredPeriods(loan, loanId, false);
            return;
        }

        // ── Auto-liquidate path ───────────────────────────────────────────
        if (adapterCalls.length == 0) {
            revert IVaipakamErrors.PeriodicSettleSwapPathRequired(loanId, shortfall);
        }
        // #4003 — a sale reads prices; a good sequencer read here also
        // records the end of an unreadable-sequencer episode. The sale's own
        // reads still refuse while prices are not vouched for.
        OracleFacet(address(this)).sequencerHealthyRecording();
        _autoLiquidatePeriodShortfall(loan, loanId, shortfall, boundary, sellAmount, adapterCalls);
    }

    /// @dev Auto-liquidate path body, factored out to keep the public
    ///      entry under the IR-stack budget. See `settlePeriodicInterest`
    ///      for the surrounding contract.
    ///
    ///      #2795 / #2796 — the sale is sized, pulled, sold and divided by the
    ///      shared forced-sale host ({ForcedSaleFacet.sellToNeed}): the least
    ///      collateral whose worst-case proceeds cover the shortfall plus the
    ///      largest charges (the keeper's quoted amount, within the host's
    ///      margin), the lender paid at most the shortfall, the extra back to
    ///      the borrower. This facet keeps the preconditions, the
    ///      consolidation, the checkpoint and its event.
    function _autoLiquidatePeriodShortfall(
        LibVaipakam.Loan storage loan,
        uint256 loanId,
        uint256 shortfall,
        uint256 boundary,
        uint256 sellAmount,
        LibSwap.AdapterCall[] calldata adapterCalls
    ) private {
        // T-090 v1.1 (#389) §5.8 layer 2 — a live intent commit is
        // force-cancelled on THIS sale's own trigger, the periodic
        // shortfall past grace (#2732), not on the HF gate: a missed
        // periodic payment is a time trigger, and a healthy borrower
        // must not be able to hold the sale off with a live intent.
        // The host re-checks the trigger itself.
        if (LibVaipakam.storageSlot().intentCommits[loanId].orderHash != bytes32(0)) {
            SwapToRepayIntentFacet(address(this)).forceCancelIntentFor(
                loanId, SwapToRepayIntentFacet.ForceCancelReason.PeriodicShortfallDue
            );
        }
        // #658 PR-B — the periodic auto-liquidate is a both-side fund-distribution
        // event (it SELLS the borrower's collateral and PAYS the lender the
        // shortfall coverage) on a loan that stays Active. Consolidate each
        // transferred side to its current NFT holder BEFORE the collateral sale +
        // lender payout, so the collateral lien / reward entry / VPFI checkpoint
        // follow the holder and the proceeds route to the current lender holder
        // (mirrors triggerPartialLiquidation). Cross-facet (Tier2 skip-not-block);
        // the just-stamp path has no payout, so it is intentionally NOT wired.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                ConsolidationFacet.eagerConsolidateBothSides.selector,
                loanId
            ),
            bytes4(0)
        );
        // #2795 — size, sell and divide on the consolidated position. The sale
        // cannot proceed without a price, so a missing or stale feed reverts
        // inside the host with the reader's own error before anything moves;
        // every route failing reverts {PeriodicSettleSwapFailed}.
        ForcedSaleFacet.ForcedSaleOutcome memory out = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    ForcedSaleFacet.sellToNeed,
                    (
                        loanId,
                        ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement,
                        sellAmount,
                        adapterCalls,
                        new LibSwap.SplitCall[](0),
                        msg.sender
                    )
                ),
                bytes4(0)
            ),
            (ForcedSaleFacet.ForcedSaleOutcome)
        );

        // The checkpoint advances on any payout. A sale that could not cover
        // the shortfall leaves the difference owed (only what arrived was
        // credited to `interestSettled`), and the event states both figures.
        LibPeriodicInterest.advanceCheckpoint(loan);
        emit PeriodicInterestAutoLiquidated(
            loanId,
            boundary,
            shortfall,
            sellAmount,
            out.lenderPaid,
            out.keeperBonus,
            out.handlingFee,
            out.borrowerExtra,
            msg.sender
        );
    }
}
