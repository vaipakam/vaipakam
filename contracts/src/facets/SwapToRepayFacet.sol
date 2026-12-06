// src/facets/SwapToRepayFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibMetricsHooks} from "../libraries/LibMetricsHooks.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibPartialSwapPlan} from "../libraries/LibPartialSwapPlan.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {VPFIDiscountFacet} from "./VPFIDiscountFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {LibSaleSizing} from "../libraries/LibSaleSizing.sol";

/**
 * @title SwapToRepayFacet
 * @author Vaipakam Developer Team
 * @notice T-090 — Borrower-initiated swap-to-repay surface. Lets the
 *         borrower swap their collateral asset into the loan's principal
 *         asset and apply the proceeds to settlement in a single
 *         transaction, instead of the 4-step withdraw → external swap →
 *         re-deposit → repay flow.
 * @dev Part of the Diamond Standard (EIP-2535). Reentrancy-guarded,
 *      pausable. ERC20-on-ERC20 loans only in v1; NFT collateral has no
 *      swap path at repay time today (T-086's prepay-listing surface is
 *      gated to the pre-grace window).
 *
 *      Two entry points, in two facets:
 *        {swapToRepayFull}    — close-out via swap, HERE. Respects
 *                               `loan.useFullTermInterest`.
 *        `swapToRepayPartial` — partial principal reduction via swap,
 *                               gated on `loan.allowsPartialRepay`. Lives in
 *                               {SwapToRepayPartialFacet} since #2416 (this
 *                               facet had reached 73 bytes under EIP-170). Same
 *                               selector, same Diamond; **refresh the two
 *                               together**.
 *
 *      Slippage cap: `cfgMaxSwapToRepaySlippageBps()` (default 300 bps =
 *      3% — tighter than the liquidation cap because the borrower picks
 *      the moment and can wait for better price action).
 *
 *      Auth: both entry points require `LibAuth.requireBorrower(loan)` —
 *      no third-party "swap-on-behalf-of". The borrower's collateral is
 *      at risk during the swap; consent must be the borrower's own.
 *      Third parties can still use `RepayFacet.repayLoan` to repay on
 *      the borrower's behalf with their own principal asset.
 *
 *      Sale sizing (#2317): in full mode the caller's `maxCollateralIn`
 *      is an UPPER BOUND, never the sale size. The facet sells the least
 *      collateral whose slippage-capped oracle floor still covers the
 *      debt ({previewSwapToRepayFull} exposes that figure); everything
 *      else stays pledged and becomes borrower-claimable.
 *
 *      Surplus principal (when the fill beats the slippage-capped floor
 *      the sale was sized against) routes to the current borrower-position
 *      NFT holder's WALLET — they took the slippage risk, they get the
 *      symmetric upside. (A sanctioned holder's surplus is frozen instead;
 *      see `holdBorrowerSurplus`.)
 *
 *      Total swap failure (every adapter reverted) reverts the whole
 *      tx — no soft-fallback in v1. Borrower can retry with better
 *      routing.
 *
 *      Yield-fee VPFI discount (§F2 / #1354): honored on BOTH entry points
 *      via the `VPFIDiscountFacet.resolveLenderYieldFeeFor` host (#1383) —
 *      BOTH entry points key it on the current lender-NFT holder
 *      (`ownerOf(loan.lenderTokenId)`), never the possibly-stale
 *      `loan.lender` field (consolidation is skip-not-block; Codex #1387 P1).
 *      Dark until the M2 `feeEntitlementEnabled` cut-over.
 */
contract SwapToRepayFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    using SafeERC20 for IERC20;

    /// @notice Emitted on a successful full swap-to-repay close-out.
    /// @param loanId The loan being settled.
    /// @param borrower The borrower side the close-out was made for: the
    ///        caller on the manual entry, the instruction's holder on the
    ///        #3752 instruction entry.
    /// @param collateralIn The collateral consumed by the swap.
    /// @param principalOut The principal asset received from the swap.
    /// @param adapterUsed The `LibSwap` adapter index that succeeded.
    /// @custom:event-category state-change/loan-mutation
    event SwapToRepayExecuted(
        uint256 indexed loanId,
        address indexed borrower,
        uint256 collateralIn,
        uint256 principalOut,
        uint256 adapterUsed
    );

    /// @notice Pre-flight check failed: the slippage floor would not
    ///         cover the loan's required principal payoff. Borrower
    ///         must raise `maxCollateralIn` or wait for better price
    ///         action.
    /// @notice #1383 — the lender yield-fee resolve host cross-facet call
    ///         reverted (should be unreachable; the host is a diamond-internal
    ///         resolve + optional VPFI vault debit).
    error LenderYieldFeeResolveFailed();

    error SwapBoundsInsufficient();

    /// @notice #3752 — the instruction entry is reached only by the Diamond's
    ///         own executor.
    error OnlyDiamondInternal();

    /// @notice #3752 — a holder's tolerance looser than the manual route's
    ///         slippage cap.
    error SlippageAboveRouteCap(uint256 capBps, uint256 routeCapBps);

    /// @notice `LibSwap.swapWithFailoverUpTo` returned `(success=false)` —
    ///         every adapter in the caller's try-list reverted or was refused
    ///         under the delivery rule (#2472), and each attempt was unwound.
    error SwapAllAdaptersFailed();

    /// @notice The loan isn't ERC20-on-ERC20 — NFT collateral / NFT
    ///         rental / illiquid-asset loans are out of scope for the
    ///         swap-to-repay surface in v1.
    error UnsupportedLoanShape();

    /// @notice Repayment attempted past the loan's grace period —
    ///         beyond that point only `DefaultedFacet` can resolve.
    ///         Mirrored from `RepayFacet`.
    error RepaymentPastGracePeriod();

    /// @notice Full swap-to-repay: swap the borrower's collateral asset
    ///         for the loan's principal asset and close the loan in
    ///         one transaction.
    /// @dev    Only `Active` loans (FallbackPending cure intentionally
    ///         out-of-scope in v1 to keep the slippage surface narrow).
    ///         ERC20-on-ERC20 loans only.
    ///
    ///         Slippage floor computed from
    ///         `LibFallback.expectedSwapOutput` × (BPS - cap) / BPS and
    ///         passed to `LibSwap` as `minOutput`. The settlement-debt
    ///         requirement is a SEPARATE post-swap assertion — passing
    ///         `requiredPrincipal` to LibSwap directly would let a
    ///         too-generous `maxCollateralIn` get consumed at arbitrarily
    ///         bad pricing (Codex round-1 P1 #1).
    ///
    ///         Lender / treasury / borrower distribution mirrors
    ///         `RepayFacet.repayLoan` for diamond-held proceeds:
    ///         direct `safeTransfer` to each destination + matching
    ///         `recordVaultDeposit` / `recordTreasuryAccrual` —
    ///         NOT `vaultDepositERC20From` (would need a self-allowance
    ///         the diamond never sets; Codex round-1 P1 #3).
    ///
    ///         Sale sizing (#2317): the facet sells ONLY the collateral the
    ///         debt needs — the least amount whose slippage-capped oracle
    ///         floor covers `lenderDue + treasuryShare` — never more, and
    ///         never more than `maxCollateralIn`. The rest of the collateral
    ///         stays pledged and is released by `claimAsBorrower`. Before
    ///         #2317 the whole `maxCollateralIn` was sold, which let an
    ///         over-generous bound convert collateral into the principal
    ///         asset far beyond what the repayment needed. A route whose
    ///         calldata is built off-chain for a fixed sell amount (0x /
    ///         1inch) must be quoted for {previewSwapToRepayFull}'s
    ///         `collateralToSell`; on-chain venues (UniV3 / Balancer) size
    ///         themselves.
    ///
    /// @param loanId           The loan to settle.
    /// @param adapterCalls     Keeper-ranked 4-DEX try-list
    ///                          (`LibSwap.AdapterCall[]`).
    /// @param maxCollateralIn  Upper bound on collateral the caller
    ///                          permits the diamond to withdraw + swap.
    ///                          Must be ≤ `loan.collateralAmount`. The
    ///                          amount actually sold is sized to the debt
    ///                          and is usually well below this bound.
    /// @param validUntil       The caller's MANDATORY transaction deadline
    ///                          (#3412): a swap is price-exposed, so one that
    ///                          waited in a queue and lands after this reverts
    ///                          instead of selling at a price the borrower never
    ///                          saw. `LibTiming.requireDeadline`.
    function swapToRepayFull(
        uint256 loanId,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint256 maxCollateralIn,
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
        _swapToRepayFull(
            loanId, adapterCalls, maxCollateralIn, validUntil, msg.sender,
            LibVaipakam.cfgMaxSwapToRepaySlippageBps()
        );
    }

    /// @notice #3752 — the same full close-out, run on the borrower holder's
    ///         standing "sell and repay before liquidation" instruction.
    /// @dev    Reached only by self-call from `ExitInstructionFacet.runExit`,
    ///         which has already established that `holder` holds the borrower
    ///         position and set the instruction, that it is due, and that the
    ///         platform is not paused, and holds the Diamond's reentrancy
    ///         guard. Only the authority and the price bound differ from the
    ///         manual entry: the holder's instruction stands in for the
    ///         holder's transaction, and the holder's tolerance (never looser
    ///         than the manual cap) stands in for the cap. The sale may use
    ///         the whole collateral; it still sells only the least that repays.
    /// @param holder The borrower-position holder whose instruction runs.
    /// @param capBps The holder's tolerance, `<=` the manual route's cap.
    /// @return collateralSold The collateral the sale consumed.
    /// @return proceeds       What the sale delivered.
    /// @return debtPaid       The debt it repaid (lender due plus the
    ///                        treasury's share); `proceeds - debtPaid` is held
    ///                        for the borrower position.
    function swapToRepayFullByInstruction(
        uint256 loanId,
        address holder,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint256 capBps,
        uint64 validUntil
    ) external whenNotPaused returns (uint256 collateralSold, uint256 proceeds, uint256 debtPaid) {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        LibTiming.requireDeadline(validUntil);
        uint256 routeCap = LibVaipakam.cfgMaxSwapToRepaySlippageBps();
        if (capBps > routeCap) revert SlippageAboveRouteCap(capBps, routeCap);
        return _swapToRepayFull(
            loanId, adapterCalls, LibVaipakam.storageSlot().loans[loanId].collateralAmount, validUntil, holder,
            capBps
        );
    }

    /// @dev The full close-out both entries run. `actor` is the borrower side
    ///      the repayment is made for: the caller on the manual entry (whose
    ///      position authority the entry checks), the instruction's holder on
    ///      the instruction entry (checked by the executor). `capBps` is the
    ///      slippage bound the sale is sized and floored at.
    function _swapToRepayFull(
        uint256 loanId,
        LibSwap.AdapterCall[] calldata adapterCalls,
        uint256 maxCollateralIn,
        uint64 validUntil,
        address actor,
        uint256 capBps
    ) private returns (uint256, uint256, uint256) {
        // T-090 v1.1 (#389) §5.8 — borrower can't run the v1 atomic
        // close path while their v1.1 intent commit is live; the
        // intent surface already pulled the collateral into custody.
        LibVaipakam.assertNoLiveIntentCommit(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // ── Pre-flight gates ─────────────────────────────────────────
        if (loan.status != LibVaipakam.LoanStatus.Active)
            revert InvalidLoanStatus();
        // Codex round-1 PR #390 P2 #4 — both PRINCIPAL and COLLATERAL
        // must be ERC20. The v0 design checked `loan.assetType` (which
        // is the principal asset type) but not `collateralAssetType` —
        // letting an ERC20-loan with NFT collateral through the gate
        // would have proceeded into ERC20 metadata calls + ERC20
        // vault withdraw against the NFT contract, with unpredictable
        // downstream reverts.
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            loan.collateralAssetType != LibVaipakam.AssetType.ERC20
        ) revert UnsupportedLoanShape();
        if (
            loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) revert UnsupportedLoanShape();
        // Codex round-1 PR #390 P1 #3 — borrower NFT ownership (not the
        // latched `loan.borrower` field) is the authority root. Claim
        // rights travel with the position NFT, so the current NFT
        // holder must be the only caller able to spend pledged collateral.
        // The caller's position authority is checked by the manual entry
        // before this body runs; on the instruction entry the executor has
        // checked that `actor` holds the borrower position.
        // #3887 — no priced collateral close while the holder is Held. Checked
        // against `actor`, so it binds both entries: the caller on the manual
        // route, the instruction's holder on the instruction route.
        LibProtectedAccount.requirePositionNotHeld(actor);

        // Block lender-side self-repay (mirrors RepayFacet:273-278).
        LibAuth.requireNotLenderSide(loan, actor);

        if (maxCollateralIn == 0 || maxCollateralIn > loan.collateralAmount)
            revert InvalidAmount();

        uint256 graceEnd = LibLoanClock.graceEnd(loan);
        if (block.timestamp > graceEnd) revert RepaymentPastGracePeriod();

        // #658 PR-B — swap-to-repay-full is a both-side close-out: it pays the
        // lender and returns the borrower surplus. Consolidate each transferred
        // side to its current NFT holder while the loan is still Active (the
        // primitive no-ops on a terminal loan), so the collateral lien, reward
        // entry, and VPFI fee-tier checkpoint follow the holder before the swap
        // withdrawal + payouts route below — mirroring the liquidation family
        // (RiskFacet) and RepayFacet. Tier2 skip-not-block: a sanctioned/excluded
        // holder must never brick a close-out. (The borrower surplus is already
        // routed to `ownerOf(borrowerTokenId)` and lender proceeds reserved via
        // #592; this adds the POSITION consolidation those don't cover.)
        LibConsolidation.consolidateToHolder(
            loanId, false, LibConsolidation.Ctx.Tier2CloseOut
        );
        LibConsolidation.consolidateToHolder(
            loanId, true, LibConsolidation.Ctx.Tier2CloseOut
        );

        // ── Build the settlement plan + required-principal target ────
        LibSettlement.ERC20Settlement memory plan = _fullSettlementPlan(loanId, loan);
        uint256 requiredPrincipal = plan.lenderDue + plan.treasuryShare;
        // #1832 — terminal seam of the lifetime interest counter.
        LibMetricsHooks.onInterestPaid(loan, plan.interest + plan.lateFee);

        // ── Size the sale to the debt (#2317) + slippage floor ───────
        // `sellAmount` is the least collateral whose slippage-capped
        // oracle floor covers `requiredPrincipal`; `maxCollateralIn` only
        // BOUNDS it (reverts `SwapBoundsInsufficient` when even the bound
        // cannot cover the debt). The floor — not `requiredPrincipal` — is
        // what LibSwap enforces, so a route can never fill below the
        // slippage cap (Codex round-1 P1 #1); the debt-cover check stays a
        // separate post-swap assertion below.
        (uint256 sellAmount, uint256 minPrincipalOut) = _sizeFullSale(
            loan.collateralAsset,
            loan.principalAsset,
            requiredPrincipal,
            maxCollateralIn,
            capBps
        );

        // ── Withdraw collateral to diamond + execute swap ────────────
        // Codex round-3 P1 #2 — aggregator adapters can partial-fill
        // and return UNSPENT input to `msg.sender` (the diamond). The
        // swap runs through `swapWithFailoverUpTo` (#2472), which measures
        // what the committing attempt actually spent on the Diamond and
        // returns it; the unspent part is refunded to the borrower's vault
        // below. Treating sellAmount as fully consumed would leave it stuck
        // on the diamond.
        // #569 Codex #572 round-4 P2 — DECREMENT the lien by exactly
        // the collateral being withdrawn for the swap (`sellAmount`),
        // rather than fully releasing it. That clears the chokepoint
        // guard for this withdraw while keeping the never-withdrawn
        // residual (`collateralAmount - sellAmount`) liened. The
        // partial-fill leftover refunded back to the vault below is
        // re-liened, so the borrower's `unconsumedCollateral` stays
        // protected until `ClaimFacet.claimAsBorrower` releases it
        // atomically with the claim withdrawal. A full release here
        // would expose that residual to a `withdrawVPFIFromVault` drain
        // by the stored borrower between this terminal and the claim
        // (when the borrower-position NFT has been transferred to a
        // different claimant). `sellAmount <= maxCollateralIn <=
        // collateralAmount`, so the decrement can't underflow the lien.
        // Safe under revert: a downstream revert rolls back the storage
        // write.
        _callEncumb2(
            CollateralLienFacet.decrementCollateralLien.selector,
            loanId,
            sellAmount
        );
        // #954 (§1.2) — pull the collateral OUT of loan.borrower's vault behind
        // the from-side move-out exemption so a borrower flagged AFTER init (and
        // holding their own position NFT, so consolidation Skipped) doesn't
        // brick this must-complete Tier-2 close-out when `getOrCreateUserVault`
        // screens the vault owner. Custody is LEAVING loan.borrower (to the
        // Diamond for the swap). The window is NARROW — closed inside the
        // helper BEFORE `swapWithFailoverUpTo` runs, so the receive-side exemption
        // is never open across the untrusted adapter call (Codex #986 r3).
        // #2440 — the borrower chose this close-out, so a short arrival is
        // refused: the sale never spends the Diamond's other balance.
        LibDelivery.requireFull(
            loan.collateralAsset,
            sellAmount,
            LibSanctionedLock.pullToDiamond(s, loan.borrower, loan.collateralAsset, sellAmount, loanId, OutflowReason.SWAP)
        );

        (bool success, uint256 outputAmount, uint256 adapterUsed, uint256 actualCollateralConsumed) =
            LibSwap.swapWithFailoverUpTo(
                loanId,
                loan.collateralAsset,
                loan.principalAsset,
                sellAmount,
                minPrincipalOut,
                address(this),
                adapterCalls
            );
        if (!success) revert SwapAllAdaptersFailed();
        // Slippage floor cleared the loan; the debt-cover bound is a
        // separate post-swap assertion (Codex round-1 P2 #2).
        if (outputAmount < requiredPrincipal) revert InsufficientProceeds();

        // ── Lender Yield Fee discount (§F2 / #1354 / #1383) ──────────
        // Key on the CURRENT lender-NFT holder, not `loan.lender`. The lender
        // consolidation above is a `Tier2CloseOut` skip-NOT-block: a sanctioned
        // holder (or the #597 `heldForLender` exclusion) leaves `loan.lender`
        // stale, so keying on it could resolve the discount — and any VPFI vault
        // debit — for the wrong party (Codex #1387 P1). `ownerOf(lenderTokenId)`
        // is the canonical current holder (the loan is pre-terminal here, so the
        // lender NFT is live). The sum `lenderDue + treasuryShare` is invariant
        // under the shift, so `requiredPrincipal` (above) and the borrower
        // surplus (below) are unchanged.
        {
            (uint256 lenderExtra, uint256 newTreasury) = _resolveLenderYieldFee(
                loanId,
                LibPositionNFT.ownerOf(loan.lenderTokenId),
                plan.interest + plan.lateFee,
                plan.treasuryShare
            );
            if (lenderExtra > 0) {
                plan.lenderShare += lenderExtra;
                plan.lenderDue = plan.principal + plan.lenderShare;
                plan.treasuryShare = newTreasury;
            }
        }

        // ── Settlement waterfall — diamond-held proceeds pattern
        //    (Codex round-1 P1 #3 — mirrors RiskFacet:702-712) ────────
        // #2440 — measured, accrued as it arrived (TreasuryFeeFacet).
        LibFacet.transferToTreasury(
            loan.principalAsset, plan.treasuryShare, LibFeeFloor.interest(plan.interest + plan.lateFee, LibVaipakam.effectiveTreasuryFeeBps(loan)));

        // #954 (§1.1) — deposit the lender proceeds behind the receive-side
        // sanctions exemption (so a lender flagged after init doesn't brick the
        // close-out), write the lender claim row, reserve the proceeds against
        // the stored lender's spend paths for EVERY ERC20, and tier-exclude a
        // transferred-and-sanctioned holder's VPFI. Routed through
        // `EncumbranceMutateFacet` (which calls the shared `LibCloseoutFreeze`)
        // via crossFacetCall so this facet stays under EIP-170 after the #959
        // merge — the Fusion intent path inlines the same helper directly.
        _callEncumb2(
            EncumbranceMutateFacet.freezeLenderProceeds.selector,
            loanId,
            plan.lenderDue
        );

        // Surplus principal → CURRENT borrower-position NFT holder's
        // EOA directly (Codex round-4 P1 #2). Routing to the vault
        // with `recordVaultDeposit` leaves the surplus unclaimable:
        // `ClaimFacet.claimAsBorrower` releases ONLY the collateral
        // asset recorded in `borrowerClaims[loanId]` (the principal
        // asset is a different asset), and `vaultWithdrawERC20` is
        // `onlyDiamondInternal`. Direct EOA transfer is the only
        // path the holder can actually realize the surplus on.
        // Resolved via `ownerOf(borrowerTokenId)` so the surplus
        // follows the NFT, not the stale `loan.borrower` field
        // (Codex round-2 P1 #1).
        uint256 surplusPrincipal = outputAmount - requiredPrincipal;
        address currentBorrowerHolder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        // #954 (§2.1) — swap-to-repay is a Tier-2 close-out that MUST complete,
        // so the surplus is never a blocking revert. #3629 — it is held for the
        // borrower position whoever holds it: into loan.borrower's vault, on the
        // `borrowerSurplusClaims` row, reserved for EVERY ERC20, for the borrower
        // claim (a flagged holder is recorded as the fail-closed claimant).
        // Routed through `EncumbranceMutateFacet`
        // (shared `LibCloseoutFreeze`) for the EIP-170 reason noted above.
        _callHoldSurplus(loanId, currentBorrowerHolder, surplusPrincipal);

        // ── Claim slots ──────────────────────────────────────────────
        // The lender claim row + lender-proceeds reservation are written inside
        // `freezeLenderProceeds` above (§1.1), so no separate write here.

        // Codex round-1 P1 #2 — record the residual pledged collateral
        // (never withdrawn from the borrower vault) + the partial-
        // fill residual the aggregator returned to the diamond
        // (Codex round-3 P1 #2). The borrower keeps everything that
        // wasn't actually consumed by the swap.
        // #569 Codex #572 round-4 P2 — `ClaimFacet.claimAsBorrower` now
        // releases the lien on this residual atomically with the claim
        // withdrawal (no longer at the Repaid transition).
        uint256 unconsumedCollateral = loan.collateralAmount - actualCollateralConsumed;
        // Push the partial-fill leftover (= sellAmount -
        // actualCollateralConsumed) back into the borrower vault
        // immediately. The "never withdrawn" portion (loan.collateralAmount
        // - sellAmount) is already in the vault; the diamond holds
        // the unspent input from the swap, so refund it now.
        uint256 partialFillRefund = sellAmount - actualCollateralConsumed;
        if (partialFillRefund > 0) {
            // #954 (§1.2) — resolving loan.borrower's vault to return their OWN
            // residual collateral must not brick when the borrower was flagged
            // after init. Its OWN narrow move-out window — separate from the
            // pre-swap collateral pull, never spanning the untrusted swap
            // (Codex #986 r3). This returns the borrower's residual (no locked-
            // share semantics), so the move-out exemption — which emits no
            // `SanctionedProceedsLocked` — is the right one.
            LibSanctionedLock.beginMoveOut(s, loan.borrower);
            // #2440 — refused unless the vault got all of it back, so the
            // re-lien and the borrower's claim match what the vault holds.
            LibDelivery.pushExact(
                loan.collateralAsset,
                LibFacet.getOrCreateVault(loan.borrower),
                partialFillRefund
            );
            LibSanctionedLock.endMoveOut(s);
            LibVaipakam.recordVaultDeposit(
                loan.borrower,
                loan.collateralAsset,
                partialFillRefund
            );
            // #569 Codex #572 round-4 P2 — RE-LIEN the refunded leftover.
            // It was decremented out of the lien before the swap-withdraw
            // above; now that it's back in the borrower's vault as part
            // of `unconsumedCollateral`, it must be re-encumbered so the
            // whole residual stays protected until the claim. Net lien
            // after this = `(collateralAmount - sellAmount) +
            // partialFillRefund` = `unconsumedCollateral`.
            _callEncumb2(
                CollateralLienFacet.incrementCollateralLien.selector,
                loanId,
                partialFillRefund
            );
        }
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: loan.collateralAsset,
            amount: unconsumedCollateral,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        });
        // #998 S10 (#1006 / #1132) — the residual collateral claim is claim-gated
        // (`claimAsBorrower`). Both holders' fail-closed frozen-claimant markers
        // are recorded centrally at the `Repaid` transition below (via
        // `EncumbranceMutateFacet.terminalize`), which covers the borrower side for the
        // residual collateral case whether or not a sanctioned principal surplus
        // was present. The `holdBorrowerSurplus` self-register (above) and
        // this central register are idempotent + first-write-wins.

        // ── Position-NFT status flip → LoanRepaid ────────────────────
        // Codex round-1 PR #390 P2 #3 — without this, marketplaces +
        // dashboards reading the NFT metadata keep showing the loan
        // as active during the claim window. Mirror RepayFacet:516-535.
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

        // ── Active prepay listing cleanup ────────────────────────────
        // Codex round-1 PR #390 P2 #1 — atomically revoke the vault's
        // ERC-1271 binding for any live prepay listing on this loan,
        // release the borrower-position-NFT lock, and clear the
        // diamond / executor / vault bookkeeping. Idempotent on loans
        // without a live listing. Placement mirrors RepayFacet:550:
        // after every safeTransfer has committed, before the status
        // flip declares the listing dead.
        LibPrepayCleanup.clearActiveListing(loan, loanId);

        // ── Transition ───────────────────────────────────────────────
        // #1132 (S10 central enforcement) — route through the
        // `EncumbranceMutateFacet.terminalize` host so the validated Active→Repaid
        // transition AND both holders' fail-closed frozen-claimant markers land
        // in one place (the standalone borrower register above was folded here).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalize.selector,
                loanId,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.Repaid
            ),
            bytes4(0)
        );

        // ── Phase-2 reward accrual close ─────────────────────────────
        // Through the diamond-internal hook InteractionRewardsFacet hosts for
        // every terminal path (#969 / #1067), by self-call: inlining the
        // {LibInteractionRewards.closeLoan} graph here put this facet over
        // EIP-170 once the reward lifecycle grew (A2-ii). `borrowerClean =
        // true` (a proper close — the borrower keeps its reward); the lender
        // never forfeits on this path. BUBBLING, exactly as the inline call
        // was — a failed reward close is not swallowed here.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(InteractionRewardsFacet.terminalRewardClose.selector, loanId, true),
            RewardHookCallFailed.selector
        );

        // Codex round-3 P2 #1 — emit the caller (current borrower-NFT
        // owner), not the latched `loan.borrower` field.
        // Codex round-4 P2 #1 — emit `actualCollateralConsumed`, not
        // the requested bound. The unspent leftover was refunded to the
        // borrower vault above; emitting the requested amount would
        // overstate the protocol-level sell volume and understate the
        // borrower's residual position on indexer / dashboard surfaces.
        emit SwapToRepayExecuted(
            loanId,
            actor,
            actualCollateralConsumed,
            outputAmount,
            adapterUsed
        );
        return (actualCollateralConsumed, outputAmount, requiredPrincipal);
    }

    /// @notice #2317 — how {swapToRepayFull} would size its sale right now.
    /// @dev    Read-only mirror of the full-mode sizing, sharing its code
    ///         path (`_fullSettlementPlan` + `_sizeFullSale`), so the figure
    ///         a caller quotes against is the figure the close-out sells.
    ///         Callers routing through an aggregator whose calldata fixes the
    ///         sell amount (0x / 1inch) should quote for `collateralToSell` or
    ///         slightly under it. The sized amount is the most any route is
    ///         authorised to sell: the adapter approves exactly that. The
    ///         figure moves with accrued interest, late fees and oracle
    ///         updates, so a quote built for it can drift by the time the
    ///         transaction lands. A route that sells LESS is accepted only if
    ///         its proceeds still clear `minPrincipalOut` (the floor for the
    ///         sized amount, which covers the debt); the collateral it did
    ///         not sell is refunded and stays pledged. A route that would
    ///         sell MORE fails on the short approval and the try-list fails
    ///         over. A quote for the whole bound — the pre-#2317 exact-in
    ///         shape — therefore fails on every such route.
    ///         Applies the same pre-flight gates that decide the NUMBERS
    ///         (status, loan shape, bound, grace) and reverts with the same
    ///         errors; it does not check caller authority, sanctions or live
    ///         intents, which gate WHO may close rather than how much sells.
    /// @param loanId          The loan to quote.
    /// @param maxCollateralIn The caller's upper bound, as it would be passed.
    /// @return collateralToSell  Collateral the close-out would sell.
    /// @return minPrincipalOut   Slippage-capped floor the sale must clear.
    /// @return requiredPrincipal Debt the proceeds must cover
    ///                           (`lenderDue + treasuryShare`).
    function previewSwapToRepayFull(uint256 loanId, uint256 maxCollateralIn)
        external
        view
        returns (uint256 collateralToSell, uint256 minPrincipalOut, uint256 requiredPrincipal)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert InvalidLoanStatus();
        if (
            loan.assetType != LibVaipakam.AssetType.ERC20 ||
            loan.collateralAssetType != LibVaipakam.AssetType.ERC20 ||
            loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
            loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid
        ) revert UnsupportedLoanShape();
        if (maxCollateralIn == 0 || maxCollateralIn > loan.collateralAmount)
            revert InvalidAmount();
        if (block.timestamp > LibLoanClock.graceEnd(loan)) revert RepaymentPastGracePeriod();
        LibSettlement.ERC20Settlement memory plan = _fullSettlementPlan(loanId, loan);
        requiredPrincipal = plan.lenderDue + plan.treasuryShare;
        (collateralToSell, minPrincipalOut) = _sizeFullSale(
            loan.collateralAsset,
            loan.principalAsset,
            requiredPrincipal,
            maxCollateralIn,
            LibVaipakam.cfgMaxSwapToRepaySlippageBps()
        );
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

    /// @notice #3186 — the one runtime copy of the partial swap-to-repay's
    ///         sizing rule ({LibPartialSwapPlan.plan}) for a sale delivering
    ///         `proceeds` on `loanId` now. `SwapToRepayPartialFacet` books by
    ///         it through a static self-call, so the sale and
    ///         {previewSwapToRepayPartial} run one compiled rule.
    /// @return why          The refusal, or `None`.
    /// @return segmentGross The accrual segment's gross, for the restart.
    /// @return p            The legs.
    function partialSwapPlan(uint256 loanId, uint256 proceeds)
        external
        view
        returns (LibPartialSwapPlan.Refusal why, uint256 segmentGross, LibPartialSwapPlan.Plan memory p)
    {
        return LibPartialSwapPlan.plan(LibVaipakam.storageSlot().loans[loanId], proceeds);
    }

    /// @dev Full-mode settlement plan at `block.timestamp` — the ONE place
    ///      both {swapToRepayFull} and {previewSwapToRepayFull} derive the
    ///      debt from, so the preview cannot drift from the close-out.
    function _fullSettlementPlan(
        uint256 loanId,
        LibVaipakam.Loan storage loan
    ) private view returns (LibSettlement.ERC20Settlement memory) {
        return LibSettlement.computeRepayment(
            loan,
            LibVaipakam.calculateLateFee(loanId),
            block.timestamp
        );
    }

    /// @dev #2317 — size the sale to the debt through the shared rule
    ///      {LibSaleSizing.sizeSale} (the intent path sizes through the
    ///      same rule, #2322), refusing with `SwapBoundsInsufficient` when even
    ///      `maxIn` cannot cover `required` at the slippage floor.
    function _sizeFullSale(
        address collateralAsset,
        address principalAsset,
        uint256 required,
        uint256 maxIn,
        uint256 capBps
    ) private view returns (uint256 sell, uint256 floor) {
        bool covers;
        (covers, sell, floor) = LibSaleSizing.sizeSale(collateralAsset, principalAsset, required, maxIn, capBps);
        if (!covers) revert SwapBoundsInsufficient();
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

    /// @dev #954 / #3629 — crossFacetCall stub for the borrower-surplus hold
    ///      (3-arg shape). Keeps the freeze bytecode in `EncumbranceMutateFacet`
    ///      so `swapToRepayFull` stays under the EIP-170 ceiling.
    function _callHoldSurplus(uint256 loanId, address holder, uint256 surplus) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.holdBorrowerSurplus.selector,
                loanId,
                holder,
                surplus
            ),
            bytes4(0)
        );
    }
}
