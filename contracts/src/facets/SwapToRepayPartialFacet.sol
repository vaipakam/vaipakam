// src/facets/SwapToRepayFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {VPFIDiscountFacet} from "./VPFIDiscountFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";

/**
 * @title SwapToRepayPartialFacet
 * @author Vaipakam Developer Team
 * @notice T-090 — the PARTIAL swap-to-repay route: swap a portion of the
 *         borrower's collateral into the loan's principal asset and apply the
 *         proceeds to a partial principal reduction, in one transaction.
 * @dev    Split out of {SwapToRepayFacet} in #2416, which had reached 73 bytes
 *         under EIP-170 — less than any guard costs, so every queued change to
 *         either swap-to-repay route was undeployable (the #1780 / #1835
 *         condition). A pure move: same storage, same Diamond, same selector
 *         and call surface; only the runtime bytecode is separate. The full
 *         route and its preview stay in {SwapToRepayFacet}. **The two must be
 *         refreshed together** — one surface across two facets, so refreshing
 *         either alone runs the routes on mismatched code.
 *
 *         The route's rules are unchanged and documented on
 *         {swapToRepayPartial}; the shared ones (slippage cap, borrower-only
 *         authority, yield-fee discount keyed on the current lender-NFT
 *         holder, total-swap-failure reverts) are those {SwapToRepayFacet}'s
 *         header states. `_callEncumb2` and `_resolveLenderYieldFee` are
 *         private helpers both facets carry, verbatim.
 */
contract SwapToRepayPartialFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    using SafeERC20 for IERC20;

    /// @notice Emitted on a successful partial swap-to-repay (principal
    ///         reduced; loan continues in Active).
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
    ///         reverted (should be unreachable; the host is a diamond-internal
    ///         resolve + optional VPFI vault debit).
    error LenderYieldFeeResolveFailed();

    /// @notice `LibSwap.swapWithFailoverUpTo` returned `(success=false)` —
    ///         every adapter in the caller's try-list reverted or was refused
    ///         under the delivery rule (#2472), and each attempt was unwound.
    error SwapAllAdaptersFailed();

    /// @notice The loan isn't ERC20-on-ERC20 — NFT collateral / NFT
    ///         rental / illiquid-asset loans are out of scope for the
    ///         swap-to-repay surface in v1.
    error UnsupportedLoanShape();

    /// @notice Partial swap-to-repay proceeds would retire the full
    ///         loan principal. To avoid leaving an Active zero-principal
    ///         loan, the borrower must use `swapToRepayFull` instead —
    ///         which carries the close-out side-effects (Repaid status,
    ///         position-NFT lifecycle, reward close).
    error PartialWouldRetireFullPrincipal();

    /// @notice Repayment attempted past the loan's grace period —
    ///         beyond that point only `DefaultedFacet` can resolve.
    ///         Mirrored from `RepayFacet`.
    error RepaymentPastGracePeriod();

    /// @notice The offer was not opted into partial repay at creation;
    ///         the partial swap-to-repay path requires the lender's
    ///         pre-consent via `Offer.allowsPartialRepay`. Mirrored
    ///         from `RepayFacet`.
    error PartialRepayNotAllowed();

    /// @notice Partial swap-to-repay proceeds resolved to less than
    ///         the asset-level `minPartialBps` floor (`loan.principal *
    ///         minPartialBps / BASIS_POINTS`). Mirrored from `RepayFacet`.
    error InsufficientPartialAmount();

    /// @notice Pass-2 A2 (#1190, Codex #1229) — reverted when a swap-to-repay
    ///         partial would LOWER the loan's health factor. Unlike a direct
    ///         partial (collateral untouched → HF always improves), a swap sells
    ///         collateral AND repays principal, so a bad swap CAN worsen HF —
    ///         this monotonicity guard (replacing the old inverted 1.5 admission
    ///         floor) is the meaningful protection here, alongside the LTV cap.
    error PartialSwapWorsensHealthFactor(uint256 hfBefore, uint256 hfAfter);

    /// @notice #3752 — the instruction entry is reached only by the Diamond's
    ///         own executor.
    error OnlyDiamondInternal();

    /// @notice #3752 — a holder's tolerance looser than the manual route's
    ///         slippage cap.
    error SlippageAboveRouteCap(uint256 capBps, uint256 routeCapBps);

    /// @notice Partial swap-to-repay: swap a portion of the borrower's
    ///         collateral for the principal asset and apply the proceeds
    ///         to a partial principal reduction. Resets the accrual
    ///         clock per `repayPartial` semantics.
    /// @dev    Gated on `loan.allowsPartialRepay` (snapshotted from
    ///         `Offer.allowsPartialRepay` at init). Post-swap HF check
    ///         per `repayPartial:771-783`.
    /// @param loanId               The loan to partially repay.
    /// @param collateralSwapAmount The collateral input to swap.
    /// @param adapterCalls         Keeper-ranked try-list.
    /// @param validUntil           The caller's MANDATORY transaction deadline
    ///                          (#3412): a swap is price-exposed, so one that
    ///                          waited in a queue and lands after this reverts
    ///                          instead of selling at a price the borrower never
    ///                          saw. `LibTiming.requireDeadline`.
    function swapToRepayPartial(
        uint256 loanId,
        uint256 collateralSwapAmount,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        // The deadline is the first precondition, as it was before #3752
        // split the body out: a late transaction is refused as late,
        // whoever sends it.
        LibTiming.requireDeadline(validUntil);
        // Borrower NFT ownership (not the latched `loan.borrower` field) is
        // the authority root: claim rights travel with the position NFT,
        // so only its current holder may spend the pledged collateral.
        LibAuth.requireBorrowerNftOwner(LibVaipakam.storageSlot().loans[loanId]);
        _swapToRepayPartial(
            loanId, collateralSwapAmount, adapterCalls, validUntil, msg.sender, false,
            LibVaipakam.cfgMaxSwapToRepaySlippageBps()
        );
    }

    /// @notice #3752 — the same partial repayment, run on the borrower
    ///         holder's standing "sell and repay before liquidation"
    ///         instruction in its reduce form.
    /// @dev    Reached only by self-call from `ExitInstructionFacet.runReduce`,
    ///         which has established that `holder` holds the borrower position
    ///         and set the instruction, that it is due and that the platform
    ///         is not paused, sized `collateralSwapAmount`, and holds the
    ///         Diamond's reentrancy guard. Every rule of the manual entry
    ///         applies unchanged (interest first, the smallest partial, no
    ///         whole-principal result, health factor not worse, back inside
    ///         the opening loan-to-value limit); only the authority and the
    ///         price bound differ.
    /// @param holder The borrower-position holder whose instruction runs.
    /// @param capBps The holder's tolerance, `<=` the manual route's cap.
    /// @return collateralSold   The collateral the sale consumed.
    /// @return proceeds         What the sale delivered.
    /// @return principalRetired The principal the repayment retired (the
    ///                          rest paid the accrued interest, and anything
    ///                          above both is held for the borrower position).
    function swapToRepayPartialByInstruction(
        uint256 loanId,
        address holder,
        uint256 collateralSwapAmount,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint256 capBps,
        uint64 validUntil
    ) external whenNotPaused returns (uint256 collateralSold, uint256 proceeds, uint256 principalRetired) {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibTiming.requireDeadline(validUntil);
        uint256 routeCap = LibVaipakam.cfgMaxSwapToRepaySlippageBps();
        if (capBps > routeCap) revert SlippageAboveRouteCap(capBps, routeCap);
        return _swapToRepayPartial(loanId, collateralSwapAmount, adapterCalls, validUntil, holder, true, capBps);
    }

    /// @dev The partial repayment both entries run. `actor` is the borrower
    ///      side it is made for: the caller on the manual entry (whose
    ///      position authority the entry checks), the instruction's holder on
    ///      the instruction entry (checked by the executor). `instructed`
    ///      marks the instruction entry: an instruction set before its holder
    ///      was sanctions-flagged still runs (#3752 design §4.1), so the
    ///      collateral pull and the unspent-input refund resolve the stored
    ///      borrower's existing vault under the narrow move-out exemption,
    ///      exactly as the full route does. The manual entry stays a voluntary
    ///      Tier-1 action. `capBps` is the slippage bound of the sale's floor.
    function _swapToRepayPartial(
        uint256 loanId,
        uint256 collateralSwapAmount,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint64 validUntil,
        address actor,
        bool instructed,
        uint256 capBps
    ) private returns (uint256, uint256, uint256) {
        // T-090 v1.1 (#389) §5.8 — same custody-conflict rationale
        // as `swapToRepayFull`; block partial-atomic while the
        // intent surface holds the collateral.
        LibVaipakam.assertNoLiveIntentCommit(loanId);
        // #2407 — refused while a live refinance request targets the loan.
        LibRefinanceRequest.assertNone(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // #594 — consolidate a transferred borrower position into the current
        // holder's vault before the partial swap operates on it (borrower side,
        // skip-not-block). A partial repay keeps the loan Active and pays NO
        // proceeds to the lender (it reduces principal in place), so only the
        // borrower side consolidates here. The FULL swap-to-repay is the
        // both-side close-out (lender paid + borrower surplus), wired in #658
        // PR-B above.
        LibConsolidation.consolidateToHolder(
            loanId, false, LibConsolidation.Ctx.Tier2CloseOut
        );

        // ── Pre-flight gates ─────────────────────────────────────────
        if (loan.status != LibVaipakam.LoanStatus.Active)
            revert InvalidLoanStatus();
        // Codex round-1 PR #390 P2 #4 (same fix as `swapToRepayFull`).
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            loan.collateralAssetType != LibVaipakam.AssetType.ERC20
        ) revert UnsupportedLoanShape();
        if (
            loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) revert UnsupportedLoanShape();
        // Codex round-1 PR #390 P1 #3 (same fix as `swapToRepayFull`).
        // The caller's position authority is checked by the manual entry
        // before this body runs; on the instruction entry the executor has
        // checked that `actor` holds the borrower position.
        // #3887 — no priced collateral close while the holder is Held. Checked
        // against `actor`, so it binds both entries: the caller on the manual
        // route, the instruction's holder on the instruction route.
        LibProtectedAccount.requirePositionNotHeld(actor);

        // Codex round-2 PR #390 P2 #1 — block lender self-repay on
        // the partial path too. The full path had this guard from
        // round-0; without the mirror, a lender who has acquired the
        // borrower-side position NFT could consume claim-bearing
        // collateral and route the partial principal + interest into
        // their own lender vault while keeping the loan Active.
        LibAuth.requireNotLenderSide(loan, actor);

        if (!loan.allowsPartialRepay) revert PartialRepayNotAllowed();

        if (collateralSwapAmount == 0 || collateralSwapAmount > loan.collateralAmount)
            revert InvalidAmount();

        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (block.timestamp > graceEnd) revert RepaymentPastGracePeriod();

        // Pass-2 A2 (#1190, Codex #1229) — capture PRE-swap HF for the
        // monotonicity gate. This loan is ERC-20-on-both-legs + liquid (asserted
        // above), so it always carries an HF. Unlike a direct partial, a swap
        // sells collateral AND repays principal, so HF is not guaranteed to
        // improve — the gate below asserts the swap does not worsen it.
        uint256 hfBefore = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
                HealthFactorCalculationFailed.selector
            ),
            (uint256)
        );

        // ── Slippage floor pre-flight ────────────────────────────────
        uint256 expectedProceeds = LibFallback.expectedSwapOutput(
            address(this),
            loan.collateralAsset,
            loan.principalAsset,
            collateralSwapAmount
        );
        uint256 minPrincipalOut = (expectedProceeds *
            (LibVaipakam.BASIS_POINTS - capBps)) /
            LibVaipakam.BASIS_POINTS;

        // ── Withdraw + swap ──────────────────────────────────────────
        // Codex round-3 P1 #2 — same partial-fill refund pattern
        // as `swapToRepayFull`: `swapWithFailoverUpTo` (#2472) returns the
        // input the committing attempt actually spent, measured on the
        // Diamond, and the unspent part is refunded below.
        // #407 PR 4 round-1 Codex P1 #3 (2026-06-12) — decrement the
        // lien by the slice we're moving out. The loan stays ACTIVE
        // here so a full release would leave the residual collateral
        // unprotected from other ERC20 withdraw surfaces.
        _decrementLienAtSwapToRepayPartial(loanId, collateralSwapAmount);
        // #2440 — the borrower chose this repayment, so a short arrival is
        // refused: the sale never spends the Diamond's other balance.
        if (instructed) {
            LibDelivery.requireFull(
                loan.collateralAsset,
                collateralSwapAmount,
                LibSanctionedLock.pullToDiamond(
                    s, loan.borrower, loan.collateralAsset, collateralSwapAmount, loanId, OutflowReason.HOLDER_SALE
                )
            );
        } else {
            LibVaultOutflow.toDiamondExact(
                loan.borrower, loan.collateralAsset, collateralSwapAmount, loanId, OutflowReason.HOLDER_SALE
            );
        }

        (bool success, uint256 outputAmount, uint256 adapterUsed, uint256 actualCollateralConsumed) =
            LibSwap.swapWithFailoverUpTo(
                loanId,
                loan.collateralAsset,
                loan.principalAsset,
                collateralSwapAmount,
                minPrincipalOut,
                address(this),
                adapterCalls
            );
        if (!success) revert SwapAllAdaptersFailed();

        // Refund partial-fill leftover collateral to borrower vault.
        uint256 partialFillRefund = collateralSwapAmount - actualCollateralConsumed;
        if (partialFillRefund > 0) {
            // #2440 — refused unless the vault got all of it back, so the
            // re-lien and the loan's collateral match what the vault holds.
            // On the instruction entry the stored borrower may have been
            // flagged since: resolve their existing vault under the narrow
            // move-out window, never spanning the swap.
            if (instructed) LibSanctionedLock.beginMoveOut(s, loan.borrower);
            LibDelivery.pushExact(
                loan.collateralAsset,
                LibFacet.getOrCreateVault(loan.borrower),
                partialFillRefund
            );
            if (instructed) LibSanctionedLock.endMoveOut(s);
            LibVaipakam.recordVaultDeposit(
                loan.borrower,
                loan.collateralAsset,
                partialFillRefund
            );
            // #407 PR 4 round-1 — restore the lien for the dust that
            // landed back in the borrower vault; the loan stays Active
            // and that collateral still backs it.
            _incrementLienAtSwapToRepayPartial(loanId, partialFillRefund);
        }


        // ── Accrued-interest split + partial bound ───────────────────
        // Pass-2 A3 (#1191) — CREDIT any periodic-settled interest so the swap
        // partial charges only the UNSETTLED accrual (else it re-charges the
        // periodic auto-liquidation's already-settled days — the audit's M1 /
        // its SwapToRepay twin). Netted here; the stale `interestSettled` is
        // zeroed at the accrual-clock reset below (the #915 credit+zero pattern).
        // #3779 — the segment's gross, kept for the one restart writer below.
        uint256 segmentGross = LibEntitlement.accruedInterestToTime(loan, block.timestamp);
        (uint256 accrued, ) = LibEntitlement.splitSettledInterest(loan, segmentGross);

        // Must at least cover the accrued interest.
        if (outputAmount < accrued) revert InsufficientProceeds();
        // What is left pays principal and, past the due date, the late fee on
        // that principal together (`principal : lateFee = BPS : lateFeeBps`),
        // so retiring the principal in parts owes what retiring it whole
        // would. The fee itself is the one late-fee rule on the principal
        // retired ({LibVaipakam.lateFeeOnPrincipal}); a rounding unit left
        // over is the borrower's surplus. The fee is booked as interest from
        // here on, and the principal left keeps its own.
        uint256 partialPrincipal = ((outputAmount - accrued) * LibVaipakam.BASIS_POINTS)
            / (LibVaipakam.BASIS_POINTS + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp));
        if (partialPrincipal == 0) revert InsufficientProceeds();
        uint256 lateFee = LibVaipakam.lateFeeOnPrincipal(loan, partialPrincipal, block.timestamp);
        accrued += lateFee;
        (uint256 treasuryShare, uint256 lenderShare) = LibEntitlement.splitTreasury(loan, accrued);

        // Codex round-1 P2 #3 — reject swaps that would retire the
        // full principal; borrower must use `swapToRepayFull` for
        // close-out side-effects.
        if (partialPrincipal >= loan.principal)
            revert PartialWouldRetireFullPrincipal();

        uint256 minPartial = (loan.principal *
            s.assetRiskParams[loan.principalAsset].minPartialBps) /
            LibVaipakam.BASIS_POINTS;
        if (partialPrincipal < minPartial) revert InsufficientPartialAmount();

        // ── Lender Yield Fee discount (§F2 / #1354 / #1383) ──────────
        // swap-to-repay-partial does NOT consolidate `loan.lender` — the lender
        // payout below resolves the CURRENT lender-NFT holder — so the discount
        // is keyed on that holder, not the (possibly stale) `loan.lender`. The
        // shift is treasury→lender, so `partialPrincipal` (already computed) and
        // the borrower surplus (below) are invariant.
        {
            address settlingLender = LibPositionNFT.ownerOf(loan.lenderTokenId);
            (uint256 lenderExtra, uint256 newTreasury) = _resolveLenderYieldFee(
                loanId,
                settlingLender,
                accrued,
                treasuryShare
            );
            if (lenderExtra > 0) {
                lenderShare += lenderExtra;
                treasuryShare = newTreasury;
            }
        }

        // ── Settle waterfall — diamond-held pattern ──────────────────
        // #2440 — measured, accrued as it arrived (TreasuryFeeFacet).
        LibFacet.transferToTreasury(loan.principalAsset, treasuryShare, LibFeeFloor.interest(accrued, LibVaipakam.effectiveTreasuryFeeBps(loan)));

        // #3629 — the lender side's part is held for the lender position:
        // open seller claims first, out of the interest, then the rest into
        // the STORED `loan.lender`'s vault on the loan's held ledger, reserved,
        // for whoever holds the lender token to claim. Nothing is paid to a
        // wallet, so a stale `loan.lender` (this path does not consolidate)
        // only names the custody vault, and a flagged holder no longer blocks
        // the borrower's own repayment: the claim is fail-closed instead.
        // #2440 — the loan is booked below as repaid by `partialPrincipal` and
        // paid through now, and this is the borrower's own choice, so the
        // payout must arrive in full; a short arrival is refused.
        uint256 lenderTotal = lenderShare + partialPrincipal;
        LibDelivery.requireFull(
            loan.principalAsset,
            lenderTotal,
            LibCloseoutFreeze.holdActiveLenderResident(
                s, loanId, loan, loan.principalAsset, lenderTotal, accrued, lenderShare
            )
        );

        // Any leftover principal (above accrued + partialPrincipal) is the
        // borrower's: #3629 — held on the loan's surplus row in the stored
        // borrower's vault, for the borrower-position holder's claim
        // (`ClaimFacet.claimHeldForBorrower` while the loan is open, or the
        // borrower claim at loan end), never paid to a wallet. Refused unless
        // it all arrived (a voluntary flow).
        uint256 surplus = outputAmount - treasuryShare - lenderTotal;
        LibCloseoutFreeze.holdBorrowerSurplus(
            s, loanId, loan, LibPositionNFT.ownerOf(loan.borrowerTokenId), surplus
        );

        // ── Loan state updates ───────────────────────────────────────
        // #1808 — through the ledger's single writer (checkpoint first).
        // `partialPrincipal < loan.principal` is pinned above.
        LibInterestLedger.reducePrincipal(s, loan, partialPrincipal, partialPrincipal);
        unchecked {
            // Codex round-1 P1 #4 — reduce collateralAmount so HF /
            // default / claim logic reflects true post-swap backing.
            // Codex round-4 P1 #1 — use `actualCollateralConsumed`,
            // not `collateralSwapAmount`. On an aggregator partial-fill
            // the unspent input was already refunded to the vault
            // (above); subtracting the FULL `collateralSwapAmount`
            // here would double-count the loss and understate the
            // remaining backing for HF / default math.
            LibLoanCollateral.reduce(loan, actualCollateralConsumed);
        }
        // #3779 — the one accrual restart, as `RepayFacet.repayPartial` makes
        // it: the new segment starts now on the reduced principal (the term
        // tuple is untouched, #641), and the settled interest beyond this
        // segment's gross is carried into it (#1191, #1229).
        LibInterestLedger.restartAccrual(loan, segmentGross);

        // ── T-034 §4.5 / #3779 — every period that is over and now has
        //    nothing short closes inline (the one close rule,
        //    {LibPeriodicInterest.closeCoveredPeriods}).
        LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true);

        // ── Post-repay HF guard ──────────────────────────────────────
        // Pass-2 A2 (#1190, Codex #1229) — MONOTONICITY, not the old inverted
        // 1.5 admission floor (which blocked a sub-floor borrower from
        // deleveraging via a swap that improves HF but doesn't fully restore
        // 1.5 — the same bug A2 fixes on `repayPartial`). Assert the swap does
        // not WORSEN HF; the tier-LTV cap below is the separate over-consumption
        // guard (#394).
        uint256 hfAfter = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
                HealthFactorCalculationFailed.selector
            ),
            (uint256)
        );
        if (hfAfter < hfBefore) revert PartialSwapWorsensHealthFactor(hfBefore, hfAfter);

        // #394 Lever A (Codex #647 round-6) — also re-check post-swap LTV against
        // THIS loan's snapshotted admission init-LTV cap. For a depth-tiered
        // loan the HF snapshot is 1e18, so the HF check alone wouldn't stop a
        // partial swap-to-repay (under a permissive slippage) from consuming
        // collateral + repaying too little and ending ABOVE the tier-cap buffer
        // the lender accepted — same guard the partial-withdrawal / fallback-cure
        // paths enforce.
        bytes memory ltvResult = LibFacet.crossFacetStaticCall(
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector, loanId),
            LTVCalculationFailed.selector
        );
        uint256 ltv = abi.decode(ltvResult, (uint256));
        if (
            ltv >
            LibVaipakam.effectiveLoanInitLtvCapBps(
                loan.initLtvCapBpsAtInit,
                LibVaipakam.assetInitLtvCeilingBps(loan.collateralAsset)
            )
        ) revert LTVExceeded();

        // Codex round-3 P2 #1 + round-4 P2 #1 — emit `msg.sender`
        // (current borrower-NFT owner, not stale `loan.borrower`)
        // and `actualCollateralConsumed` (not the requested amount).
        emit SwapToRepayPartialExecuted(
            loanId,
            actor,
            actualCollateralConsumed,
            outputAmount,
            partialPrincipal,
            adapterUsed
        );
        if (lateFee != 0) {
            emit PartialRepayLateFee(
                loanId, partialPrincipal, lateFee, LibLoanClock.lateFeeStart(loan, block.timestamp)
            );
        }
        return (actualCollateralConsumed, outputAmount, partialPrincipal);
    }

    /// @dev #407 PR 4 round-1 Codex P1 #3 (2026-06-12) — consolidated
    ///      cross-facet helpers. One per arg-shape; each call site
    ///      picks the selector.
    function _callEncumb2(bytes4 selector, uint256 loanId, uint256 arg2) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(selector, loanId, arg2),
            bytes4(0)
        );
    }

    /// @dev #1383 — resolve the lender yield-fee discount for `settlingLender`
    ///      via the `VPFIDiscountFacet` host, so the try-VPFI-then-direct-
    ///      reduction delivery bytecode stays off this at-EIP-170 facet. Returns
    ///      the deltas to fold into the settlement (`lenderShare += lenderExtra;
    ///      treasuryShare = newTreasury`). The host emits the analytics
    ///      passthrough on the VPFI-payment path, so the caller drops
    ///      `vpfiDeducted`. `settlingLender` is `loan.lender` on the consolidated
    ///      full close-out, or the current `ownerOf(lenderTokenId)` on the
    ///      non-consolidated partial path.
    function _resolveLenderYieldFee(
        uint256 loanId,
        address settlingLender,
        uint256 interestForQuote,
        uint256 treasuryShare
    ) private returns (uint256 lenderExtra, uint256 newTreasury) {
        // #1383 — short-circuit the ineligible/dark case with an INLINED
        // eligibility read (`consent OR Full`, no cross-facet routing) before
        // the host call. Keeps the resolve a strict no-op for every
        // unstamped/no-consent loan and never routes to `VPFIDiscountFacet` when
        // no discount can apply.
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
            LenderYieldFeeResolveFailed.selector
        );
        (lenderExtra, newTreasury, ) = abi.decode(ret, (uint256, uint256, uint256));
    }

    function _decrementLienAtSwapToRepayPartial(uint256 loanId, uint256 consumed) private {
        _callEncumb2(CollateralLienFacet.decrementCollateralLien.selector, loanId, consumed);
    }

    function _incrementLienAtSwapToRepayPartial(uint256 loanId, uint256 added) private {
        _callEncumb2(CollateralLienFacet.incrementCollateralLien.selector, loanId, added);
    }
}
