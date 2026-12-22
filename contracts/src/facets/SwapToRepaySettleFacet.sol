// src/facets/SwapToRepaySettleFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibPartialSwapPlan} from "../libraries/LibPartialSwapPlan.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {VPFIDiscountFacet} from "./VPFIDiscountFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title SwapToRepaySettleFacet
 * @author Vaipakam Developer Team
 * @notice The settlement half of the partial swap-to-repay: what happens to a
 *         partial sale's proceeds once they are on the Diamond, and the
 *         preview of that settlement.
 * @dev    Split off {SwapToRepayPartialFacet} along its sell / settle seam,
 *         because that facet had no EIP-170 room left. The partial facet keeps
 *         both entries, every gate, the health factor read before the sale,
 *         the lien decrement, the collateral pull, the sale and the
 *         unspent-input refund; it then self-calls {settlePartialSwapProceeds}
 *         here, which books the proceeds by the one sizing rule
 *         ({LibPartialSwapPlan.plan}, inlined only here and in the preview)
 *         and runs the post-sale checks. No token crosses the hop: the
 *         proceeds were measured on the Diamond by the sale and are moved
 *         from there by this facet's own steps.
 *
 *         #4537 C3b — it is also the ONE settlement of a swap-to-repay,
 *         whatever sold: the single-asset routes and the basket routes
 *         (`BasketHolderStepFacet`) both hand it the measured proceeds.
 *         {settleFullSwapProceeds} closes the loan from them (the full
 *         route's waterfall, moved here whole from `SwapToRepayFacet`), and
 *         the partial booking (`_bookPartial`) is shared by
 *         {settlePartialSwapProceeds} and {settleBasketPartialProceeds}; only
 *         the collateral side and the post-sale check differ (one asset and
 *         its health factor and loan-to-value, or the legs the sale already
 *         reduced and the basket's one health valuation).
 *
 *         The two events are declared byte-identical to the ones the partial
 *         facet used to emit, so their topics are unchanged; the errors this
 *         body raises are the partial facet's own declarations (reached
 *         through {LibPartialSwapPlan.revertFor}) or re-declared here
 *         byte-identical, so their selectors are unchanged.
 *
 *         **Refreshed together with SwapToRepayPartialFacet,
 *         ExitInstructionFacet and SwapToRepayFacet**: a partial facet
 *         refreshed onto a Diamond that does not route
 *         {settlePartialSwapProceeds} reverts `FunctionDoesNotExist` on every
 *         partial repayment (a hard revert, never an unbooked sale). It also
 *         reaches the treasury fee host, the seller-claim host, the lender-side
 *         host and the loan clock, so it joins those families too.
 */
contract SwapToRepaySettleFacet is IVaipakamErrors {
    /// @notice Emitted on a successful partial swap-to-repay (principal
    ///         reduced; loan continues in Active). Byte-identical to the
    ///         declaration it replaces on {SwapToRepayPartialFacet}.
    /// @param loanId The loan being partially repaid.
    /// @param borrower The borrower side the repayment was made for: the
    ///        caller on the manual entry, the instruction's holder on the
    ///        #3752 instruction entry.
    /// @param collateralIn The collateral consumed by the swap.
    /// @param principalOut The principal asset received from the swap.
    /// @param partialPrincipal The principal amount retired.
    /// @param adapterUsed The `LibSwap` adapter index that succeeded.
    /// @custom:event-category state-change/loan-mutation
    event SwapToRepayPartialExecuted(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 collateralIn,
        uint256 principalOut,
        uint256 partialPrincipal,
        uint256 adapterUsed
    );

    /// @notice The late fee a partial repayment paid on the principal it
    ///         retired after the loan's due date. Declared byte-identical to
    ///         `RepayFacet.PartialRepayLateFee`, so one topic covers both
    ///         partial routes. Not emitted when no late fee is due.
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

    /// @notice #1383 — the lender yield-fee resolve host cross-facet call
    ///         reverted (should be unreachable). Byte-identical to the
    ///         partial facet's declaration.
    error LenderYieldFeeResolveFailed();

    /// @notice A partial sale left the loan's health factor lower than before
    ///         it. Byte-identical to the partial facet's declaration.
    error PartialSwapWorsensHealthFactor(uint256 hfBefore, uint256 hfAfter);

    /// @notice The settlement is reached only by the Diamond's own partial
    ///         swap-to-repay. Byte-identical to the partial facet's
    ///         declaration.
    error OnlyDiamondInternal();

    /// @notice How a swap-to-repay's proceeds were divided. Every unit of
    ///         `proceeds` is in `lenderPaid + treasuryShare + borrowerSurplus`.
    /// @param proceeds        What the sale raised, measured on the Diamond.
    /// @param principal       The principal retired.
    /// @param interest        The interest and late fee paid.
    /// @param lateFee         The late fee within `interest`.
    /// @param lenderPaid      The principal plus the lender side's part of the
    ///                        interest, held for the lender position.
    /// @param treasuryShare   The treasury's part of the interest.
    /// @param borrowerSurplus What is left, held for the borrower position.
    struct RepaySettled {
        uint256 proceeds;
        uint256 principal;
        uint256 interest;
        uint256 lateFee;
        uint256 lenderPaid;
        uint256 treasuryShare;
        uint256 borrowerSurplus;
    }

    /// @notice #3186 — the legs a partial swap-to-repay
    ///         (`SwapToRepayPartialFacet.swapToRepayPartial`) of
    ///         `collateralAmount` would book now, sized by the rule that route
    ///         uses ({LibPartialSwapPlan.plan}), at the expected proceeds and
    ///         at the slippage floor. Refusals are returned, never raised.
    /// @dev    Loan-level only. Not covered, because they depend on the caller
    ///         or on the state after the sale: who may run it (the borrower
    ///         position's manager, not the lender side, not a Held account),
    ///         and the post-sale checks (the health factor no worse, the
    ///         loan-to-value back inside the loan's opening limit). The real
    ///         fill may differ from both figures shown; anything above the
    ///         interest and principal is held for the borrower position.
    function previewSwapToRepayPartial(uint256 loanId, uint256 collateralAmount)
        external
        view
        returns (LibPartialSwapPlan.Preview memory)
    {
        return LibPartialSwapPlan.preview(loanId, collateralAmount);
    }

    /// @notice Book a partial swap-to-repay's proceeds, already measured on
    ///         the Diamond, and run the post-sale checks.
    /// @dev    `address(this)`-gated. Reached only from
    ///         `SwapToRepayPartialFacet`, which holds the Diamond's reentrancy
    ///         guard (or runs under the instruction executor that does), has
    ///         applied every gate, read `hfBefore` before the sale, sold, and
    ///         refunded the unspent input. Carries no `nonReentrant` of its
    ///         own for that reason. Fund flow, in order: the treasury share of
    ///         the interest (through the fee host, measured), the lender side's
    ///         interest share plus the retired principal held for the lender
    ///         position (seller claims first, then the stored lender's vault on
    ///         the loan's held ledger; refused unless all of it arrived), and
    ///         any remainder held for the borrower position on the loan's
    ///         surplus row. Nothing is paid to a wallet.
    /// @param loanId       The loan.
    /// @param outputAmount What the sale delivered to the Diamond.
    /// @param consumed     The collateral the sale actually spent.
    /// @param hfBefore     The health factor before the sale.
    /// @param actor        The borrower side the repayment is made for.
    /// @param adapterUsed  The adapter index that succeeded, for the event.
    /// @return principalRepaid The principal the repayment retired.
    function settlePartialSwapProceeds(
        uint256 loanId,
        uint256 outputAmount,
        uint256 consumed,
        uint256 hfBefore,
        address actor,
        uint256 adapterUsed
    ) external returns (uint256 principalRepaid) {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        RepaySettled memory r = _bookPartial(loanId, loan, outputAmount);
        // Codex round-4 P1 #1 — the collateral the sale actually spent; the
        // unspent input was already refunded to the vault and re-liened.
        LibLoanCollateral.reduce(loan, consumed);

        // ── Post-repay guards ────────────────────────────────────────
        // Pass-2 A2 (#1190, Codex #1229) — the sale must not worsen HF.
        uint256 hfAfter = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
                HealthFactorCalculationFailed.selector
            ),
            (uint256)
        );
        if (hfAfter < hfBefore) revert PartialSwapWorsensHealthFactor(hfBefore, hfAfter);

        // #394 Lever A — post-sale LTV back inside the loan's opening cap.
        uint256 ltv = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
                LTVCalculationFailed.selector
            ),
            (uint256)
        );
        if (
            ltv >
            LibVaipakam.effectiveLoanInitLtvCapBps(
                loan.initLtvCapBpsAtInit,
                LibVaipakam.assetInitLtvCeilingBps(LibLoanCollateral.asset(loan))
            )
        ) revert LTVExceeded();

        emit SwapToRepayPartialExecuted(loanId, actor, consumed, outputAmount, r.principal, adapterUsed);
        _emitLateFee(loanId, loan, r);
        return r.principal;
    }

    /// @notice #4537 C3b — book a basket partial swap-to-repay's proceeds,
    ///         already measured on the Diamond, by the same booking as the
    ///         single-asset partial, and run the basket's post-sale check.
    /// @dev    `address(this)`-gated. Reached only from
    ///         `BasketHolderStepFacet.swapToRepayBasketPartial`, which holds the
    ///         Diamond guard, has applied every gate, read `hfBefore` (the
    ///         basket's one health valuation) before the sale, and sold the
    ///         legs (each leg's amount and lien already lowered by the leg
    ///         sale). Fund flow as {settlePartialSwapProceeds}. The check: the
    ///         basket's health read from the loan as it now stands must not be
    ///         below `hfBefore` (`PartialSwapWorsensHealthFactor`).
    /// @param loanId       The basket loan.
    /// @param outputAmount What the leg sales delivered to the Diamond.
    /// @param hfBefore     The basket health factor before the sale (1e18).
    /// @return r How the proceeds were divided.
    function settleBasketPartialProceeds(uint256 loanId, uint256 outputAmount, uint256 hfBefore)
        external
        returns (RepaySettled memory r)
    {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        r = _bookPartial(loanId, loan, outputAmount);
        (uint256 hfAfter,,) = IBasketHealth(address(this)).basketHealthFactor(loanId);
        if (hfAfter < hfBefore) revert PartialSwapWorsensHealthFactor(hfBefore, hfAfter);
        _emitLateFee(loanId, loan, r);
    }

    /// @notice Close a loan from a full swap-to-repay's proceeds, already
    ///         measured on the Diamond: the one full settlement of the
    ///         single-asset route (`SwapToRepayFacet`) and the basket route
    ///         (`BasketHolderStepFacet.swapToRepayBasketFull`).
    /// @dev    `address(this)`-gated; every caller holds the Diamond guard,
    ///         has applied its gates, consolidated both sides, sold, and put
    ///         the collateral it did not sell back (the single-asset route's
    ///         refund and claim row, the basket's legs in kind). Fund flow, in
    ///         order: the debt now (`LibSettlement.computeRepayment`) must be
    ///         covered (`InsufficientProceeds`); the treasury share of the
    ///         interest and late fee (through the fee host, measured, a
    ///         refused share parked); the principal plus the lender side's
    ///         part held for the lender position (`SettlementLegFacet`, the
    ///         lender claim row written there); the rest held for the borrower
    ///         position on the loan's surplus row. Then both position tokens
    ///         read Repaid, any prepay listing is cleared, the loan moves
    ///         Active to Repaid with both claimant markers, and the reward
    ///         entry closes clean. Nothing is paid to a wallet.
    /// @param loanId   The loan.
    /// @param proceeds What the sale delivered to the Diamond.
    /// @return r How the proceeds were divided.
    function settleFullSwapProceeds(uint256 loanId, uint256 proceeds) external returns (RepaySettled memory r) {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibSettlement.ERC20Settlement memory plan =
            LibSettlement.computeRepayment(loan, LibVaipakam.calculateLateFee(loanId), block.timestamp);
        uint256 required = plan.lenderDue + plan.treasuryShare;
        // The sale's floor cleared it; the debt cover is its own assertion
        // (Codex round-1 P2 #2).
        if (proceeds < required) revert InsufficientProceeds();
        // #1832 — terminal seam of the lifetime interest counter.
        LibMetricsHooks.onInterestPaid(loan, plan.interest + plan.lateFee);

        // ── Lender Yield Fee discount (§F2 / #1354 / #1383) ──────────
        // Keyed on the CURRENT lender-NFT holder (Codex #1387 P1): a skipped
        // consolidation can leave `loan.lender` stale. The sum
        // `lenderDue + treasuryShare` is invariant under the shift.
        {
            (uint256 lenderExtra, uint256 newTreasury) = _resolveLenderYieldFee(
                loanId, LibPositionNFT.ownerOf(loan.lenderTokenId), plan.interest + plan.lateFee, plan.treasuryShare
            );
            if (lenderExtra > 0) {
                plan.lenderShare += lenderExtra;
                plan.lenderDue = plan.principal + plan.lenderShare;
                plan.treasuryShare = newTreasury;
            }
        }

        // #2440 — measured, accrued as it arrived. #3396 — a refused share
        // waits in the stored borrower's vault (source 2).
        LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.principalAsset,
            plan.treasuryShare,
            LibFeeFloor.interest(plan.interest + plan.lateFee, LibVaipakam.effectiveTreasuryFeeBps(loan))
        );

        // #954 §1.1 / #3396 — the lender proceeds, claim row and reservation
        // through the one host of a refused lender leg.
        LibFacet.crossFacetCall(
            abi.encodeCall(
                SettlementLegFacet.freezeLenderProceedsOrPark,
                (
                    // #3268 — the close-out repays the principal outstanding.
                    LibVaipakam.LegTerms(
                        loanId,
                        loan.lenderTokenId,
                        LibVaipakam.LegPurpose.Repayment,
                        loan.principalAsset,
                        plan.lenderDue,
                        plan.principal
                    )
                )
            ),
            bytes4(0)
        );

        // #954 §2.1 / #3629 — the surplus is held for the borrower position
        // on the loan's surplus row, never paid to a wallet, never blocking.
        r.borrowerSurplus = proceeds - required;
        LibCloseoutFreeze.holdBorrowerSurplus(
            s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), r.borrowerSurplus
        );

        // Codex round-1 PR #390 P2 #3 — both position tokens read Repaid.
        _markRepaid(loan.borrowerTokenId, loanId);
        _markRepaid(loan.lenderTokenId, loanId);
        // Codex round-1 PR #390 P2 #1 — any live prepay listing is cleared
        // after every payout has committed, before the status flip.
        LibPrepayCleanup.clearActiveListing(loan, loanId);
        // #1132 — the validated Active→Repaid transition and both holders'
        // fail-closed claimant markers, in one host.
        LibFacet.crossFacetCall(
            abi.encodeCall(
                EncumbranceMutateFacet.terminalize, (loanId, LibVaipakam.LoanStatus.Active, LibVaipakam.LoanStatus.Repaid)
            ),
            bytes4(0)
        );
        // #969 / #1067 — the reward entry closes clean (a proper close).
        LibFacet.crossFacetCall(
            abi.encodeCall(InteractionRewardsFacet.terminalRewardClose, (loanId, true)), RewardHookCallFailed.selector
        );

        r.proceeds = proceeds;
        r.principal = plan.principal;
        r.interest = plan.interest + plan.lateFee;
        r.lateFee = plan.lateFee;
        r.lenderPaid = plan.lenderDue;
        r.treasuryShare = plan.treasuryShare;
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The ONE partial booking (#3186 sizing, #3629 holds, #3779
    ///      accrual), shared by the single-asset and the basket partial
    ///      settlements: size by {LibPartialSwapPlan.plan} (refusing by its
    ///      reasons), resolve the lender's yield-fee discount, take the
    ///      treasury share, hold the lender side's part, hold the rest for
    ///      the borrower position, retire the principal, restart accrual and
    ///      close every covered period. The collateral side is the caller's.
    function _bookPartial(uint256 loanId, LibVaipakam.Loan storage loan, uint256 outputAmount)
        private
        returns (RepaySettled memory r)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // ── Accrued-interest split + partial bound ───────────────────
        // #3186 — sized by the one rule {LibPartialSwapPlan.plan}; the
        // preview above runs the same rule on the expected proceeds.
        (LibPartialSwapPlan.Refusal why, uint256 segmentGross, LibPartialSwapPlan.Plan memory plan) =
            LibPartialSwapPlan.plan(loan, outputAmount);
        LibPartialSwapPlan.revertFor(why);

        // ── Lender Yield Fee discount (§F2 / #1354 / #1383) ──────────
        // The partial route does NOT consolidate `loan.lender` — the lender
        // payout below resolves the CURRENT lender-NFT holder — so the discount
        // is keyed on that holder. The shift is treasury→lender, so
        // `plan.principal` and the borrower surplus are invariant.
        {
            address settlingLender = LibPositionNFT.ownerOf(loan.lenderTokenId);
            (uint256 lenderExtra, uint256 newTreasury) = _resolveLenderYieldFee(
                loanId,
                settlingLender,
                plan.interest,
                plan.treasuryShare
            );
            if (lenderExtra > 0) {
                plan.lenderShare += lenderExtra;
                plan.treasuryShare = newTreasury;
            }
        }

        // ── Settle waterfall — diamond-held pattern ──────────────────
        // #2440 — measured, accrued as it arrived (TreasuryFeeFacet).
        // #3396 — a refused share waits in the stored borrower's vault (source 2).
        LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.principalAsset,
            plan.treasuryShare,
            LibFeeFloor.interest(plan.interest, LibVaipakam.effectiveTreasuryFeeBps(loan))
        );

        // #3629 — the lender side's part is held for the lender position:
        // open seller claims first, out of the interest, then the rest into
        // the STORED `loan.lender`'s vault on the loan's held ledger, reserved,
        // for whoever holds the lender token to claim. Nothing is paid to a
        // wallet. #2440 — the borrower's own choice, so a short arrival is
        // refused. #3396 — through the one host of a refused lender leg: when
        // the token refuses the lender's vault, the share waits in the stored
        // borrower's vault under a lien for the lender side.
        uint256 lenderTotal = plan.lenderShare + plan.principal;
        LibDelivery.requireFull(
            loan.principalAsset,
            lenderTotal,
            abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        SettlementLegFacet.holdLenderResidentOrPark,
                        (
                            // #3268 — the principal this step books.
                            LibVaipakam.LegTerms(
                                loanId,
                                loan.lenderTokenId,
                                LibVaipakam.LegPurpose.Repayment,
                                loan.principalAsset,
                                lenderTotal,
                                plan.principal
                            ),
                            loan.borrower,
                            plan.interest,
                            plan.lenderShare
                        )
                    ),
                    bytes4(0)
                ),
                (uint256)
            )
        );

        // Any leftover (above interest + principal) is the borrower's: #3629 —
        // held on the loan's surplus row in the stored borrower's vault, for
        // the borrower-position holder's claim, never paid to a wallet.
        uint256 surplus = outputAmount - plan.treasuryShare - lenderTotal;
        LibCloseoutFreeze.holdBorrowerSurplus(
            s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), surplus
        );

        // ── Loan state updates ───────────────────────────────────────
        // #1808 — through the ledger's single writer (checkpoint first).
        LibInterestLedger.reducePrincipal(s, loan, plan.principal, plan.principal);
        // #3779 — the one accrual restart, as `RepayFacet.repayPartial` makes it.
        LibInterestLedger.restartAccrual(loan, segmentGross);
        // T-034 §4.5 / #3779 — every period that is over and now has nothing
        // short closes inline.
        LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true);

        r.proceeds = outputAmount;
        r.principal = plan.principal;
        r.interest = plan.interest;
        r.lateFee = plan.lateFee;
        r.lenderPaid = lenderTotal;
        r.treasuryShare = plan.treasuryShare;
        r.borrowerSurplus = surplus;
    }

    /// @dev The late fee a partial repayment paid, when there was one.
    function _emitLateFee(uint256 loanId, LibVaipakam.Loan storage loan, RepaySettled memory r) private {
        if (r.lateFee != 0) {
            emit PartialRepayLateFee(loanId, r.principal, r.lateFee, LibLoanClock.lateFeeStart(loan, block.timestamp));
        }
    }

    /// @dev Flip one position token's status to Repaid.
    function _markRepaid(uint256 tokenId, uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector, tokenId, loanId, LibVaipakam.LoanPositionStatus.LoanRepaid
            ),
            NFTStatusUpdateFailed.selector
        );
    }

    /// @dev #1383 — resolve the lender yield-fee discount for `settlingLender`
    ///      through the `VPFIDiscountFacet` host (the same helper the full
    ///      route carries). A strict no-op for an ineligible loan.
    function _resolveLenderYieldFee(
        uint256 loanId,
        address settlingLender,
        uint256 interestForQuote,
        uint256 treasuryShare
    ) private returns (uint256 lenderExtra, uint256 newTreasury) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (treasuryShare == 0 || !LibVPFIDiscount.lenderYieldFeeEligible(loan, settlingLender)) {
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
            LenderYieldFeeResolveFailed.selector
        );
        (lenderExtra, newTreasury, ) = abi.decode(ret, (uint256, uint256, uint256));
    }
}
