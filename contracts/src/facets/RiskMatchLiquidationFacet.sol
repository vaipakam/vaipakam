// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibFallbackCustody} from "../libraries/LibFallbackCustody.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {LibOwedAtInternalMatch} from "../libraries/LibOwedAtInternalMatch.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {SwapToRepayIntentFacet} from "./SwapToRepayIntentFacet.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {MetricsFacet} from "./MetricsFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibInterestPayment, IInterestPaymentHost} from "../libraries/LibInterestPayment.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibInternalMatchPriority} from "../libraries/LibInternalMatchPriority.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";

/**
 * @title RiskMatchLiquidationFacet
 * @author Vaipakam Developer Team
 * @notice Internal-match liquidation — the opposing-loan settlement path
 *         that pairs two (or three, in a closed A→B→C→A chain)
 *         liquidatable loans and settles them against each other at
 *         oracle price, with zero aggregator slippage and a per-leg
 *         matcher incentive.
 * @dev    Part of the Diamond Standard (EIP-2535). Reentrancy-guarded,
 *         pausable. Extracted verbatim from {RiskFacet} (Issue #66) so
 *         neither facet exceeds the EIP-170 24,576-byte runtime
 *         contract-size limit — RiskFacet had grown 541 bytes over.
 *         This is a pure relocation: no logic change. The facet shares
 *         Diamond storage with every other facet via {LibVaipakam}, so
 *         the move needs no storage migration.
 *
 *         Surface:
 *           - {triggerInternalMatchLiquidation} — permissionless 2-loan
 *             or 3-loan internal match.
 *           - {attemptInternalMatchAutoDispatch} — cross-facet-only
 *             auto-dispatch hook the external-liquidation entry points
 *             ({RiskFacet.triggerLiquidation}, {DefaultedFacet},
 *             {ClaimFacet}) call before falling through to the
 *             aggregator path.
 *
 *         #1566 slice 2 — a FallbackPending leg's collateral is the
 *         `fallbackVaultCustody` row in its borrower's vault under the
 *         collateral lien, so EVERY leg settles by the one vault path: the
 *         paying loan's row moves out with explicit `FallbackCustodyMoved`
 *         row moves (`MatchToLender`, `MatchToMatcher`), its lien drops by
 *         the moved amount, and its vault pays the receiving lender and the
 *         matcher (see {_consumeLeg}, {_payLeg}).
 *         REFRESH TOGETHER: {FallbackCustodyFacet, RiskFacet, DefaultedFacet,
 *         ClaimFacet, AddCollateralFacet, RepayFacet,
 *         RiskMatchLiquidationFacet} share that one custody rule. Pre-slice-2
 *         code here would pay a FallbackPending leg out of the Diamond's own
 *         balance although slice-2 producers left it in the vault.
 */
contract RiskMatchLiquidationFacet is DiamondReentrancyGuard, DiamondPausable {
    /// @dev EC-003 Phase 3 — restricts a call to cross-facet only
    ///      (`msg.sender == address(this)`, i.e., another facet inside
    ///      the Diamond reached us via `address(this).call(...)`).
    ///      External callers via the Diamond's fallback have
    ///      `msg.sender == EOA`. Same pattern `VaultFactoryFacet` uses
    ///      for its cross-facet-only entry-points.
    error OnlyDiamondInternal();
    /// @dev Extracted modifier body — keeps the modifier a thin wrapper
    ///      so each call site inlines one function call, deduping bytecode.
    function _checkDiamondInternal() private view {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
    }
    modifier onlyDiamondInternal() {
        _checkDiamondInternal();
        _;
    }

    // ── Internal-match validation errors ──────────────────────────────
    /// @notice The master kill-switch (`internalMatchEnabled`) is off.
    error InternalMatchDisabled();
    /// @notice One of the loans referenced isn't in a matchable status
    ///         (`Active` or `FallbackPending`). EC-003 Phase 1 widened the
    ///         allowed set from `{Active}` to `{Active, FallbackPending}`
    ///         so loans whose at-fallback swap failed transiently can
    ///         still be rescued via internal match when conditions
    ///         normalize.
    error InternalMatchLoanNotMatchable(uint256 loanId);
    /// @notice One of the leg assets has no trustworthy oracle price right
    ///         now. Reached when the primary feed is stale past the
    ///         volatile/stable ceiling OR the Soft 2-of-N secondary quorum
    ///         disagrees. Internal match settles at oracle price (no DEX
    ///         swap), so the only blocking condition is "we can't trust
    ///         any number for this asset." EC-003 Phase 1.
    error InternalMatchAssetUnpriceable(address asset);
    /// @notice Caller passed the same loan ID for two legs of a match.
    error InternalMatchSelfPair(uint256 loanId);
    /// @notice The two loans don't form an opposing pair —
    ///         `A.principalAsset == B.collateralAsset` AND
    ///         `A.collateralAsset == B.principalAsset` must both hold.
    error InternalMatchAssetMismatch(uint256 loanIdA, uint256 loanIdB);
    /// @notice The 3-loan chain doesn't form a closed `A→B→C→A` cycle.
    error InternalMatchChainBroken(uint256 loanIdA, uint256 loanIdB, uint256 loanIdC);
    /// @notice The loan's current LTV is below its snapshotted
    ///         liquidation threshold — it isn't liquidatable yet, so
    ///         internal-match can't fire.
    error InternalMatchLtvBelowFloor(uint256 loanId, uint256 currentLtvBps, uint256 floorBps);
    // #591 — `InternalMatchFallbackTopUpUnsupported` removed. Topped-up
    // FallbackPending loans are matchable via the top-up-aware unwind: the
    // match sizes a leg against its fallback custody row only (`_matchable`;
    // #1566 slice 2 moved that custody from the Diamond into the borrower's
    // vault) and the top-up stays with the borrower side, so the former
    // eligibility/skip/defence-in-depth gates are gone.
    /// @notice #591 (Codex #605 P1) — a leg has no matchable collateral
    ///         (`LibVaipakam.internalMatchableCollateral == 0`): a zero-
    ///         collateral loan, a loan with a live swap-to-repay intent, or
    ///         a FallbackPending loan whose fallback custody row an earlier
    ///         partial match fully consumed (any top-up never participates
    ///         in a match). Such a leg has nothing to contribute,
    ///         so it is non-matchable — matching it would hand the counterparty's
    ///         collateral to this loan's lender with no reciprocal debt
    ///         reduction. Rejected at the eligibility gate; the executors also
    ///         fail closed if any leg's `moved` amount is zero.
    error InternalMatchNoMatchableCollateral(uint256 loanId);

    /// @notice Emitted by `triggerInternalMatchLiquidation` on a valid
    ///         match. PR4 is validation-only and emits this from the
    ///         no-op success path; PR5 will repurpose the same event
    ///         after the execution body lands (cross-vault collateral
    ///         transfer + incentive payout + status transition).
    ///         The two indexed leg fields make event-grep cheap for
    ///         the keeper-bot detector that scans matches.
    /// @custom:event-category state-change/loan-mutation
    event InternalMatchExecuted(
        uint256 indexed loanIdA,
        uint256 indexed loanIdB,
        uint256 loanIdC,
        address matcher,
        uint256 notionalA,
        uint256 notionalB,
        uint256 notionalC,
        uint256 incentivePaidA,
        uint256 incentivePaidB,
        uint256 incentivePaidC
    );

    /// @notice #4131 — why a leg's matcher fee is below the rate.
    ///         `None`: the fee is the whole rate on the debt cleared.
    ///         `ReducedForLender`: the paying collateral could not cover the
    ///         debt and the whole fee, so the fee gave way (to zero if need
    ///         be) and the lender was paid first. `FlaggedMatcher`: the matcher
    ///         is flagged by the sanctions screen. `PartyToLoan`: the matcher is
    ///         the stored lender or borrower of a loan in the match, or holds
    ///         one of their position tokens. In the last two no fee is taken:
    ///         it stays in the paying borrower's vault.
    enum MatchFeeReason {
        None,
        ReducedForLender,
        FlaggedMatcher,
        PartyToLoan
    }

    /// @notice #4131 — one leg of an internal match: the debt it cleared on
    ///         `loanId`, paid out of `payingLoanId`'s collateral (the receiving
    ///         loan's lending asset), and the fee the matcher was paid on top,
    ///         with the reason when it is below the rate. Emitted once per
    ///         leg, after {InternalMatchExecuted}.
    /// @custom:event-category informational/liquidation
    event InternalMatchLegSettled(
        uint256 indexed loanId,
        uint256 indexed payingLoanId,
        address indexed matcher,
        uint256 debtCleared,
        uint256 feePaid,
        MatchFeeReason feeReason
    );

    /// @notice #2625 item 3 — the auto-dispatch found a match for `loanId`
    ///         but refused it because a move inside it delivered short
    ///         (`TokenDeliveryShort`): in practice a leg whose token charges on
    ///         transfer. Nothing moved: the match was unwound whole, and
    ///         `loanId` continues to its own liquidation, default or claim
    ///         path in the same transaction, which pays the lender first —
    ///         inside the internal-match priority window too, which stops
    ///         holding the loan for the rest of the transaction.
    /// @param loanId      The loan being liquidated / defaulted / claimed.
    /// @param candidateId The opposing loan the match would have used.
    /// @param asset       The token that delivered short. The two legs of a
    ///                    match move different tokens, so this names the leg.
    /// @param requested   What the move sent.
    /// @param received    What its recipient actually received.
    /// @custom:event-category informational/liquidation
    event InternalMatchRefusedShortDelivery(
        uint256 indexed loanId,
        uint256 indexed candidateId,
        address asset,
        uint256 requested,
        uint256 received
    );

    /**
     * @notice Internal-liquidation match path (B.2 / PR4) — validates a
     *         2-loan or 3-loan match without yet mutating state.
     *
     *         The validation surface ratified in plan-mode Q&A:
     *           1. Kill-switch (`internalMatchEnabled`) must be on.
     *           2. Loans referenced must be `LoanStatus.Active`.
     *           3. No leg may repeat (self-pair / chain-repeat).
     *           4. Asset opposition — 2-loan: `A.principalAsset ==
     *              B.collateralAsset && A.collateralAsset ==
     *              B.principalAsset`; 3-loan chain: `A.principalAsset
     *              == B.collateralAsset && B.principalAsset ==
     *              C.collateralAsset && C.principalAsset ==
     *              A.collateralAsset`.
     *           5. Each leg's current LTV must be at or above its
     *              snapshotted liquidation threshold (`HF < 1` ⇔
     *              loan is liquidatable).
     *           6. Tier-1 sanctions gate on `msg.sender`.
     *
     *         PR4 ships intentionally body-less: after all gates pass
     *         the function emits a placeholder `InternalMatchExecuted`
     *         with zero notional / incentive fields and returns. PR5
     *         fills in the matched-collateral movement + incentive
     *         payout + status transitions. The kill-switch defaults
     *         `false` so production deploys never reach this path
     *         until governance flips it on AFTER PR5 has landed.
     *
     * @param  loanIdA  First leg loan ID.
     * @param  loanIdB  Second leg loan ID (must oppose A).
     * @param  loanIdC  Third leg loan ID for a 3-loan chain, or `0`
     *                  to skip the chain branch and run a 2-loan
     *                  match.
     */
    function triggerInternalMatchLiquidation(
        uint256 loanIdA,
        uint256 loanIdB,
        uint256 loanIdC
    ) external nonReentrant whenNotPaused {
        // T-090 v1.1 (#389) §5.8 layer 2 — force-cancel any live
        // v1.1 commit on each leg if HF below liquidation
        // threshold; otherwise revert `IntentPending`. The
        // internal-match liquidator withdraws from every leg's
        // borrower vault simultaneously, so a live commit on any of
        // the three legs would leave an order fillable against
        // collateral the match is taking.
        if (LibVaipakam.storageSlot().intentCommits[loanIdA].orderHash != bytes32(0)) {
            SwapToRepayIntentFacet(address(this)).forceCancelIntentFor(
                loanIdA, SwapToRepayIntentFacet.ForceCancelReason.HFBelowLiquidationThreshold
            );
        }
        if (LibVaipakam.storageSlot().intentCommits[loanIdB].orderHash != bytes32(0)) {
            SwapToRepayIntentFacet(address(this)).forceCancelIntentFor(
                loanIdB, SwapToRepayIntentFacet.ForceCancelReason.HFBelowLiquidationThreshold
            );
        }
        if (LibVaipakam.storageSlot().intentCommits[loanIdC].orderHash != bytes32(0)) {
            SwapToRepayIntentFacet(address(this)).forceCancelIntentFor(
                loanIdC, SwapToRepayIntentFacet.ForceCancelReason.HFBelowLiquidationThreshold
            );
        }
        // Tier-1 sanctions: the matcher receives a fee per leg;
        // blocking sanctioned wallets here keeps the value-receipt
        // path closed.
        LibVaipakam._assertNotSanctioned(msg.sender);

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.protocolCfg.internalMatchEnabled) revert InternalMatchDisabled();

        // Self-pair / chain-repeat. Includes the C=A and C=B cases
        // when C is non-zero. A zero C means "skip 3-way", so the
        // A/B duplicate is the only check that matters there.
        if (loanIdA == loanIdB) revert InternalMatchSelfPair(loanIdA);
        if (loanIdC != 0) {
            if (loanIdC == loanIdA) revert InternalMatchSelfPair(loanIdA);
            if (loanIdC == loanIdB) revert InternalMatchSelfPair(loanIdB);
        }

        // EC-003 Phase 1 — matchable status set widened from {Active} to
        // {Active, FallbackPending}. FallbackPending loans that failed at-
        // fallback swap transiently (slippage > 6%, DEX revert, oracle stale
        // at that moment) can still be rescued via internal match in a
        // later block when conditions normalize. The oracle gate below
        // filters out FallbackPending legs whose asset *truly* lost its
        // price feed.
        if (
            s.loans[loanIdA].id == 0 ||
            !_isMatchableStatus(s.loans[loanIdA].status)
        ) revert InternalMatchLoanNotMatchable(loanIdA);
        if (
            s.loans[loanIdB].id == 0 ||
            !_isMatchableStatus(s.loans[loanIdB].status)
        ) revert InternalMatchLoanNotMatchable(loanIdB);

        // Asset opposition — 2-loan symmetric form.
        if (loanIdC == 0) {
            if (
                s.loans[loanIdA].principalAsset != s.loans[loanIdB].collateralAsset ||
                s.loans[loanIdA].collateralAsset != s.loans[loanIdB].principalAsset
            ) {
                revert InternalMatchAssetMismatch(loanIdA, loanIdB);
            }
        } else {
            // 3-loan cycle A→B→C→A.
            if (
                s.loans[loanIdC].id == 0 ||
                !_isMatchableStatus(s.loans[loanIdC].status)
            ) revert InternalMatchLoanNotMatchable(loanIdC);
            if (
                s.loans[loanIdA].principalAsset != s.loans[loanIdB].collateralAsset ||
                s.loans[loanIdB].principalAsset != s.loans[loanIdC].collateralAsset ||
                s.loans[loanIdC].principalAsset != s.loans[loanIdA].collateralAsset
            ) {
                revert InternalMatchChainBroken(loanIdA, loanIdB, loanIdC);
            }
        }

        // Per-leg gates. Active legs go through the LTV-floor check
        // (which requires a fresh oracle reading and reverts if the
        // collateral is illiquid or the loan is below the trigger).
        // FallbackPending legs are by definition past the LTV threshold
        // (they already attempted liquidation) — they only need the
        // oracle to be PRICEABLE so the cross-vault transfer settles
        // at a trustworthy number. EC-003 Phase 1.
        _gateMatchableLeg(loanIdA);
        _gateMatchableLeg(loanIdB);
        if (loanIdC != 0) _gateMatchableLeg(loanIdC);

        // #3819 — one executor for 2-loan and 3-loan matches: every loan
        // clears debt of one value and gives collateral worth that value plus
        // the matcher's fee ({_planMatch}); inside each loan the lender is paid
        // interest first, then the late fee, then principal. It emits
        // `InternalMatchExecuted` itself, so the explicit trigger and the
        // auto-dispatch report a match through one emit each.
        _executeMatch([loanIdA, loanIdB, loanIdC], loanIdC == 0 ? 2 : 3, msg.sender);
    }

    /// @dev #591 — collateral eligible for the internal-match draw on this
    ///      leg. For a `FallbackPending` leg it is the fallback custody row
    ///      (`fallbackVaultCustody`, #1566 slice 2): the at-fallback
    ///      collateral, held in the borrower's vault under the lien, and NOT
    ///      `collateralAmount`, which also counts every AddCollateral
    ///      top-up. A top-up never participates in a match (it stays with
    ///      the borrower side, see `_settleFallbackOrTransitionPostMatch`),
    ///      so sizing by the row keeps the draw inside the episode's custody
    ///      and `_consumeLeg`'s row debit exact. For an Active leg it is the
    ///      full `collateralAmount`, and 0 while a swap-to-repay intent is
    ///      live. Renamed from `_diamondMatchable`: since slice 2 nothing a
    ///      match draws rests in the Diamond.
    function _matchable(LibVaipakam.Loan storage loan) private view returns (uint256) {
        // Single source of truth (shared with MetricsFacet's candidate scan).
        return LibVaipakam.internalMatchableCollateral(loan.id);
    }


    /// @dev #691 / #658 — single-copy cross-facet bridges to the eager
    ///      consolidation entries. RiskMatchLiquidationFacet is size-tight, so
    ///      the multi-loan internal match re-anchors each participating loan to
    ///      its current NFT holder via a few-byte cross-facet call (one body
    ///      each, compiled once). Both-side eager consolidation BEFORE settlement
    ///      re-anchors every leg's borrower/lender to the live holder so the
    ///      collateral lien + reward entry + VPFI checkpoint follow it (each
    ///      vault movement refreshes the owner's VPFI tier record at the write,
    ///      #1820). Tier2 skip-not-block; FallbackPending
    ///      legs are a benign no-op (`consolidateToHolder` excludes them: the
    ///      episode's custody row and lien stay keyed to the stored borrower
    ///      until it ends). Proceeds were already
    ///      current-holder-safe via #585 `lenderClaims` + `claimAsBorrower`;
    ///      this closes the position-effect-accounting gap (#680 F3).
    ///
    ///      NOTE (Codex #693): unlike preclose/refinance, the internal-match
    ///      executors do NOT clear active prepay / parallel-sale listings before
    ///      consolidating — by construction they can't have one. Every listing
    ///      writer requires ERC721/ERC1155 collateral (the four `NFTPrepay*`
    ///      facets revert `UnsupportedCollateralForV1`; `OfferParallelSaleFacet`
    ///      reverts `UnsupportedCollateralForParallelSale`), but an internal-
    ///      match leg requires ORACLE-PRICEABLE collateral — Active legs through
    ///      `_requireLtvAboveFloor`→`calculateLTV` (reverts on illiquid/NFT) and
    ///      FallbackPending legs through `_assertOraclePriceable(collateralAsset)`.
    ///      So an internal-match leg's `prepayListingOrderHash` /
    ///      `offerPrepayListingOrderHash` is always 0 and `_isExcludedLive`'s
    ///      listing branch can never fire here.
    function _eagerBothSidesIM(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                ConsolidationFacet.eagerConsolidateBothSides.selector,
                loanId
            ),
            bytes4(0)
        );
    }

    /// @dev #3819 — one leg of a match. Leg `k` pays loan `ids[k]` (the
    ///      RECEIVING loan) out of the collateral of loan `ids[(k + 1) % n]`
    ///      (the PAYING loan), whose collateral asset is the receiving loan's
    ///      principal asset, so every figure here is in that asset. Sized by
    ///      {_planMatch}; held in memory because the executor sits near the
    ///      stack ceiling (#691).
    struct Leg {
        /// @dev Debt cleared on the receiving loan. All of it goes to that
        ///      loan's lender side (the treasury's ordinary share of the
        ///      interest and late fee in it aside).
        uint256 debt;
        /// @dev The matcher's fee, on top of `debt`, out of the paying
        ///      collateral. Cut first when the collateral is short.
        uint256 fee;
        /// @dev Why `fee` is below the rate on `debt` (#4131).
        MatchFeeReason feeReason;
        /// @dev The part of `debt` that is not principal: unpaid interest plus
        ///      the late fee on the principal the leg clears, booked as interest
        ///      through the one interest booking, whatever the loan's status.
        uint256 charge;
        /// @dev The part of `charge` that is the late fee.
        uint256 lateFee;
        /// @dev The part of `debt` that clears principal.
        uint256 principal;
        /// @dev The accrual segment's gross interest before the match.
        uint256 segmentGross;
        /// @dev The leg paid all the unpaid interest (so the accrual restarts).
        bool interestPaid;
        /// @dev The leg cleared everything the receiving loan owes.
        bool full;
        /// @dev The match does not clear the receiving loan in full and leaves
        ///      its own matchable collateral (its custody row, when
        ///      FallbackPending) worth nothing a later match could size, read
        ///      from the state after the legs ({_planMatch}): it closes in the
        ///      match ({_closeExhausted}, or the FallbackPending close in
        ///      {_settleFallbackOrTransitionPostMatch}).
        bool exhausted;
    }

    /// @dev Execute a 2-loan (`n == 2`, A↔B) or 3-loan (`n == 3`, A→B→C→A)
    ///      match. #3819 — one sizing rule for both shapes ({_planMatch}):
    ///      every loan has debt of one value `V` cleared and gives collateral
    ///      worth `V` plus the matcher's fee, at the price read in this match,
    ///      so nothing passes between the loans' parties. Inside each loan the
    ///      leg pays unpaid interest first, then the late fee, then principal
    ///      ({_payLeg}, {_applyLeg}). A loan whose debt is fully cleared
    ///      transitions to `InternalMatched`; a residual stays in its status.
    function _executeMatch(uint256[3] memory ids, uint256 n, address matcher) private {
        // #691 / #658 (#680 F3) — consolidate every participating loan to its
        // current NFT holders while still open (before settlement), so each
        // leg's borrower/lender position effects (lien, reward, VPFI
        // checkpoint) follow the live holder. On the auto-dispatch path the
        // triggering loan is idempotently re-consolidated.
        for (uint256 k; k < n; ++k) _eagerBothSidesIM(ids[k]);

        Leg[3] memory legs = _planMatch(ids, n, matcher);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        // Funds first, leg by leg: each paying loan's collateral is consumed
        // (row, then lien) before its vault pays, so the chokepoint guard sees
        // the reduced lien (#569 §4.4 / #1566 slice 2).
        for (uint256 k; k < n; ++k) _payLeg(s, ids[k], ids[(k + 1) % n], legs[k], matcher);

        // State: each paying borrower's collateral falls by what its vault
        // paid (every leg delivered in full, #2625 item 3); each receiving
        // loan's principal and accrual follow the leg.
        for (uint256 k; k < n; ++k) {
            LibLoanCollateral.reduce(s.loans[ids[(k + 1) % n]], legs[k].debt + legs[k].fee);
            _applyLeg(s, ids[k], legs[k]);
        }

        // Status transitions and the fallback snapshot. Loan `k` paid leg
        // `k - 1` out of its collateral and received leg `k`.
        for (uint256 k; k < n; ++k) {
            Leg memory paid = legs[(k + n - 1) % n];
            _settleFallbackOrTransitionPostMatch(s.loans[ids[k]], paid.debt + paid.fee, legs[k]);
        }

        emit InternalMatchExecuted(
            ids[0], ids[1], ids[2],
            matcher,
            legs[0].debt + legs[0].fee, legs[1].debt + legs[1].fee, legs[2].debt + legs[2].fee,
            legs[0].fee, legs[1].fee, legs[2].fee
        );
        for (uint256 k; k < n; ++k) {
            emit InternalMatchLegSettled(
                ids[k], ids[(k + 1) % n], matcher, legs[k].debt, legs[k].fee, legs[k].feeReason
            );
        }
    }

    /// @dev #3819 — size every leg of a match by one rule, at the price read
    ///      in this match (each leg's two assets are priceable: the gates):
    ///
    ///      - `owed_i` is what loan `i` owes its lender now ({_owed});
    ///      - `V = min_i(value(owed_i) rounded up,
    ///                  value(matchable_i) rounded down)`, the GROSS value of
    ///        the collateral, never net of the fee;
    ///      - leg `i` clears debt worth `V` on loan `i` (rounded down; all of
    ///        `owed_i` for the loan whose debt is `V`), and the paying loan
    ///        gives that debt plus the matcher's fee from its collateral, the
    ///        fee bounded by what the paying collateral has left after the
    ///        debt ({_sizeLeg}).
    ///
    ///      So no loan gives more than the debt cleared for it plus the stated
    ///      fee, an under-water loan's lender is paid up to its own
    ///      collateral's whole value, and the fee never comes out of a
    ///      lender's side: where the collateral covers the debt but not the
    ///      debt plus the fee (a thin margin, or a loan under water), the fee
    ///      shrinks, to zero if need be, before the lender's leg does (lender
    ///      first). The executed event states the fee actually taken, and each
    ///      leg's event why it is below the rate. A flagged matcher's fee is
    ///      zero (#817), and so is the fee of a matcher who is a party to any
    ///      loan in the match (#4131): it is never taken, and stays in the
    ///      paying borrower's vault.
    function _planMatch(uint256[3] memory ids, uint256 n, address matcher)
        private
        view
        returns (Leg[3] memory legs)
    {
        uint256 feeBps = LibVaipakam.cfgInternalMatchIncentivePerLegBps();
        MatchFeeReason waived = MatchFeeReason.None;
        if (LibVaipakam.isSanctionedAddress(matcher)) waived = MatchFeeReason.FlaggedMatcher;
        else if (_isParty(ids, n, matcher)) waived = MatchFeeReason.PartyToLoan;
        if (waived != MatchFeeReason.None) {
            feeBps = 0;
            for (uint256 k; k < n; ++k) legs[k].feeReason = waived;
        }
        Sizing memory z;
        uint256 v = type(uint256).max;
        for (uint256 k; k < n; ++k) {
            uint256 kv = _sizeLoan(z, legs[k], ids[k], k);
            if (kv < v) v = kv;
        }
        for (uint256 k; k < n; ++k) _sizeLeg(z, legs[k], ids, n, k, v, feeBps);
        // Exhaustion is read from the state the legs leave, never from the
        // sizing figures (two rounding paths can tie or miss by a unit): a
        // loan the match does not clear in full is exhausted when no debt
        // amount can be sized from what is left of its matchable collateral
        // after the leg it pays. A later match sizes a leg's debt as the
        // amount of this asset its value buys, rounded down ({_sizeLeg}), so
        // a remainder worth a unit of value that buys no whole unit back (a
        // low-decimal or high-priced asset) is exhausted too, not only one
        // worth nothing.
        for (uint256 k; k < n; ++k) {
            if (legs[k].full) continue;
            Leg memory paid = legs[(k + n - 1) % n];
            legs[k].exhausted = !_canSizeDebtFrom(
                LibVaipakam.storageSlot().loans[ids[k]].collateralAsset, z.matchable[k] - paid.debt - paid.fee
            );
        }
    }

    /// @dev Whether a later match could size any debt from `left` of
    ///      `asset`: its gross value, rounded down, buys back at least one
    ///      unit of the asset, rounded down (the two reads {_sizeLoan} and
    ///      {_sizeLeg} make).
    function _canSizeDebtFrom(address asset, uint256 left) private view returns (bool) {
        if (left == 0) return false;
        NumeraireValueFacet nv = NumeraireValueFacet(address(this));
        uint256 value = nv.getNumeraireValue(asset, left, false);
        return value != 0 && nv.getAmountForNumeraireValue(asset, value, false) != 0;
    }

    /// @dev #4131 — whether `matcher` is a party to any loan in the match:
    ///      its stored lender or borrower, or the current holder of either
    ///      position token. A party is paid no fee, so it cannot steer its own
    ///      loans into a match to take part of the collateral back.
    function _isParty(uint256[3] memory ids, uint256 n, address matcher) private view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        for (uint256 k; k < n; ++k) {
            LibVaipakam.Loan storage loan = s.loans[ids[k]];
            if (
                matcher == loan.lender || matcher == loan.borrower
                    || matcher == LibPositionNFT.holderOrZero(loan.lenderTokenId)
                    || matcher == LibPositionNFT.holderOrZero(loan.borrowerTokenId)
            ) return true;
        }
        return false;
    }

    /// @dev Per-loan figures {_planMatch} sizes from, one memory pointer.
    struct Sizing {
        uint256[3] owed;
        uint256[3] interest;
        uint256[3] lateFeeBps;
        uint256[3] owedValue;
        uint256[3] matchable;
        /// @dev Matchable collateral value, gross (never net of the fee).
        uint256[3] capValue;
    }

    /// @dev Loan `k`'s figures; returns the smaller of its owed value and its
    ///      collateral's gross value. The fee is not taken out here: sizing a
    ///      leg net of the fee would hand the fee the lender's share of a thin
    ///      or under-water collateral. {_sizeLeg} bounds the fee instead.
    function _sizeLoan(Sizing memory z, Leg memory leg, uint256 loanId, uint256 k)
        private
        view
        returns (uint256 kv)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (z.owed[k], z.interest[k], z.lateFeeBps[k], leg.segmentGross) = _owed(loan);
        z.matchable[k] = _matchable(loan);
        z.owedValue[k] = NumeraireValueFacet(address(this)).getNumeraireValue(loan.principalAsset, z.owed[k], true);
        z.capValue[k] =
            NumeraireValueFacet(address(this)).getNumeraireValue(loan.collateralAsset, z.matchable[k], false);
        // #591 (Codex #605 P1) — a leg with nothing matchable would make the
        // match one-sided: refuse it before anything moves.
        if (z.capValue[k] == 0) revert InternalMatchNoMatchableCollateral(loanId);
        kv = z.owedValue[k] < z.capValue[k] ? z.owedValue[k] : z.capValue[k];
    }

    /// @dev Leg `k` at match value `v`: the debt it clears on loan `ids[k]`
    ///      and the fee on top, bounded by the paying loan's collateral.
    function _sizeLeg(
        Sizing memory z,
        Leg memory leg,
        uint256[3] memory ids,
        uint256 n,
        uint256 k,
        uint256 v,
        uint256 feeBps
    ) private view {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[ids[k]];
        uint256 debt = z.owedValue[k] == v
            ? z.owed[k]
            : NumeraireValueFacet(address(this)).getAmountForNumeraireValue(loan.principalAsset, v, false);
        if (debt > z.owed[k]) debt = z.owed[k];
        uint256 payerMatchable = z.matchable[(k + 1) % n];
        if (debt > payerMatchable) debt = payerMatchable;
        if (debt == 0) revert InternalMatchNoMatchableCollateral(ids[(k + 1) % n]);
        // The fee is on top of the debt and takes only what the paying
        // collateral has left after it: a thin or under-water collateral cuts
        // the fee, to zero if need be, never the lender's leg.
        uint256 fee = (debt * feeBps) / LibVaipakam.BASIS_POINTS;
        if (debt + fee > payerMatchable) {
            fee = payerMatchable - debt;
            leg.feeReason = MatchFeeReason.ReducedForLender;
        }
        leg.debt = debt;
        leg.fee = fee;
        _split(leg, z.owed[k], z.interest[k], z.lateFeeBps[k], loan.principal);
    }

    /// @dev #3819 — what `loan` owes its lender now, in its principal asset:
    ///      unpaid interest (the segment's gross accrual less the settled
    ///      credit, as a partial liquidation reads it), principal, and the late
    ///      fee on the whole principal (zero inside the term).
    ///
    ///      One rule for both statuses (design ruling 2026-12-01). A leg on a
    ///      FallbackPending loan pays what a cure of that part would pay, on
    ///      the loan's own clock and with the cure's late fee, and NEVER the
    ///      fallback bonus: the bonus pays a lender for being closed out in
    ///      kind, and a match pays the lender in the lending asset. The bonus
    ///      stays in the snapshot for the close-out in kind only
    ///      ({_settleFallbackOrTransitionPostMatch}).
    function _owed(LibVaipakam.Loan storage loan)
        private
        view
        returns (uint256 owed, uint256 interest, uint256 lateFeeBps, uint256 segmentGross)
    {
        segmentGross = LibEntitlement.grossBorrowInterest(loan);
        (interest, ) = LibEntitlement.splitSettledInterest(loan, segmentGross);
        lateFeeBps = LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp);
        owed = interest + loan.principal + (loan.principal * lateFeeBps) / LibVaipakam.BASIS_POINTS;
    }

    /// @dev #3819 — split a leg's debt the way the receiving loan is paid:
    ///      unpaid interest first; what is left clears principal and the late
    ///      fee ON THAT PRINCIPAL together (`principal : lateFee = BPS :
    ///      lateFeeBps`), so a part match charges the late fee only on the
    ///      principal it clears and the residual keeps its own. The late fee
    ///      is a share of the open principal, so charging all of it on a part
    ///      match would charge the residual twice: once now, and again when
    ///      the residual itself is repaid or matched late. A leg that
    ///      covers the whole debt is the whole debt.
    function _split(
        Leg memory leg,
        uint256 owed,
        uint256 interest,
        uint256 lateFeeBps,
        uint256 principal
    ) private pure {
        leg.interestPaid = leg.debt >= interest;
        if (leg.debt >= owed) {
            leg.debt = owed;
            leg.full = true;
            leg.principal = principal;
            leg.charge = owed - principal;
            leg.lateFee = leg.charge - interest;
            return;
        }
        uint256 paidInterest = leg.interestPaid ? interest : leg.debt;
        uint256 rest = leg.debt - paidInterest;
        // A part leg is short of `principal + fee` (fee = principal ×
        // lateFeeBps / BPS, rounded down), so this rounds to less than the
        // whole principal: a part leg never leaves a loan with no principal,
        // and a FallbackPending loan with zero principal cannot exist.
        leg.principal = (rest * LibVaipakam.BASIS_POINTS) / (LibVaipakam.BASIS_POINTS + lateFeeBps);
        leg.lateFee = rest - leg.principal;
        leg.charge = paidInterest + leg.lateFee;
    }

    /// @dev #1566 slice 2 — consume one leg's collateral on the PAYING loan,
    ///      before `_payLeg` withdraws it from that loan's borrower vault.
    ///      Keyed on the paying loan, never the receiving one: when both
    ///      legs of a match are FallbackPending each paying row must debit
    ///      its own `moved`, and `_payLeg`'s `loanId` is the RECEIVING
    ///      loan (keying the debit on it would debit the wrong row).
    ///
    ///        - FallbackPending paying loan: its collateral IS the
    ///          `fallbackVaultCustody` row, so first refuse a legacy
    ///          Diamond-held row by name (`requireVaultHeld`; owner decision
    ///          O1 = A, no migration), then move the row out explicitly:
    ///          `moved - incentive` as `MatchToLender` to the receiving lender
    ///          and `incentive` as `MatchToMatcher` to the matcher, so every
    ///          unit leaving the custody carries its own `FallbackCustodyMoved`
    ///          event and destination.
    ///        - Every paying loan, whatever its status: decrement the
    ///          collateral lien by `moved`. A FallbackPending row is liened
    ///          since entry, so the decrement is no longer conditional on the
    ///          status, and it must precede the vault withdraw (the
    ///          chokepoint guard reads the lien at withdraw time).
    ///
    ///      Order is row, then lien, then withdraw: the move-out order
    ///      `FallbackCustodyFacet` uses, so the VPFI tier exclusion drops
    ///      before the balance does and the record never dips below its final
    ///      value (each write refreshes it, #1820).
    function _consumeLeg(
        uint256 payingLoanId,
        uint256 moved,
        uint256 incentive,
        address receivingLender,
        address matcher
    ) private {
        if (
            LibVaipakam.storageSlot().loans[payingLoanId].status ==
            LibVaipakam.LoanStatus.FallbackPending
        ) {
            LibFallbackCustody.requireVaultHeld(payingLoanId);
            if (moved > incentive) {
                LibFallbackCustody.debit(
                    payingLoanId,
                    moved - incentive,
                    LibFallbackCustody.Move.MatchToLender,
                    receivingLender
                );
            }
            if (incentive > 0) {
                LibFallbackCustody.debit(
                    payingLoanId,
                    incentive,
                    LibFallbackCustody.Move.MatchToMatcher,
                    matcher
                );
            }
        }
        LibEncumbrance.decrementCollateralLien(payingLoanId, moved);
    }

    /// @dev Pay one leg of an internal match out of the paying borrower's
    ///      vault: the receiving loan's lender side gets `leg.debt`, the
    ///      matcher gets `leg.fee` on top.
    ///
    ///      One vault path for every leg (#1566 slice 2): a FallbackPending
    ///      paying leg's collateral rests in the paying borrower's vault as the
    ///      `fallbackVaultCustody` row, under the lien, like an Active leg's.
    ///      {_consumeLeg} runs first on the PAYING loan (row moves + lien
    ///      decrement), so the withdraw guard sees the reduced lien.
    ///
    ///      #3819 — lender first, interest first, one rule for both statuses:
    ///      the interest and late fee in the leg (`leg.charge`) go to the
    ///      Diamond and are booked through the one interest booking
    ///      (`RepayPeriodicFacet.bookInterestPayment`), so the treasury's share
    ///      follows the ordinary rule, open seller claims are paid first and the
    ///      loan's clock counts the interest settled once; the principal goes
    ///      into the stored lender's vault. On a FallbackPending loan the
    ///      treasury's share taken here is the treasury's cut of the lender's
    ///      interest, and stays apart from the snapshot's treasury due, which
    ///      is the borrower's and scales with the principal left (#4127).
    ///      Every move is refused, reverting the whole match, unless it arrived
    ///      in full (`TokenDeliveryShort`, #2625 item 3), so the caller clears
    ///      exactly `leg.debt`. The matcher's fee is not measured: a charge on
    ///      it falls on the matcher, who chose the match, and books no one as
    ///      paid.
    /// @param matcher Beneficiary of the fee. The caller passes the genuine
    ///        matcher, never `msg.sender`: on the auto-dispatch path the body
    ///        runs inside an `onlyDiamondInternal` self-call, where
    ///        `msg.sender` is the Diamond.
    function _payLeg(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        uint256 payingLoanId,
        Leg memory leg,
        address matcher
    ) private {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = loan.principalAsset;
        address payingBorrower = s.loans[payingLoanId].borrower;
        // Read before this leg moves anything, for the #2427 record.
        uint256 heldBefore = s.heldForLender[loanId];
        uint256 booked = leg.charge;
        uint256 toVault = leg.debt - booked;

        _consumeLeg(payingLoanId, leg.debt + leg.fee, leg.fee, loan.lender, matcher);
        // #821 (Codex #832 P1) — resolve the receiving (stored) lender's vault
        // under the receive-side sanctions exemption so a lender flagged after
        // loan-init doesn't brick the settlement; the share stays frozen by the
        // claim-side stored-owner gate.
        if (toVault > 0) LibSanctionedLock.getOrCreateVaultLocked(s, loan.lender, loanId, asset, toVault);
        // #821 (Codex #832 r2 P1) — the from-side move-out exemption for the
        // whole withdraw span, so a borrower flagged after init (or after
        // entering fallback) doesn't brick the settlement.
        LibSanctionedLock.beginMoveOut(s, payingBorrower);
        if (booked > 0) {
            LibVaultOutflow.toDiamondExact(payingBorrower, asset, booked, payingLoanId, OutflowReason.LIQUIDATION);
        }
        if (toVault > 0) {
            // #3205 part 2 — the matched counterparty: the paying loan's
            // borrower vault into the receiving loan's stored lender's vault.
            LibDelivery.requireFull(
                asset,
                toVault,
                LibVaultOutflow.toMatchedCounterparty(
                    payingBorrower, asset, toVault, payingLoanId, loanId, OutflowReason.LIQUIDATION
                )
            );
        }
        if (leg.fee > 0) {
            LibVaultOutflow.toIncentive(payingBorrower, asset, leg.fee, matcher, payingLoanId, OutflowReason.INCENTIVE);
        }
        LibSanctionedLock.endMoveOut(s);

        uint256 lenderPaid = toVault;
        if (booked > 0) {
            (uint256 paid, uint256 settled) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        IInterestPaymentHost.bookInterestPayment,
                        (loanId, booked, booked, LibInterestPayment.SOURCE_INTERNAL_MATCH)
                    ),
                    bytes4(0)
                ),
                (uint256, uint256)
            );
            // Credited only with interest that arrived: a lender-side delivery
            // that arrived short undoes the whole match.
            if (settled != booked) revert IVaipakamErrors.TokenDeliveryShort(asset, booked, settled);
            lenderPaid += paid;
        }
        // #2427 — the step's record, while `loan.status` is still the status
        // the step ran in.
        LibOwedAtInternalMatch.onStep(
            s, loan, heldBefore, leg.principal, leg.charge - leg.lateFee, leg.lateFee, lenderPaid, leg.fee
        );
    }

    /// @dev #3819 — the receiving loan's principal and accrual after its leg.
    ///      The principal falls through the ledger's single writer: delivered
    ///      to the held balance on a part match, left in the terminal lender
    ///      claim row on a full one (#1209 / #1808). After a part match
    ///      that paid the unpaid interest, the accrual restarts on the reduced
    ///      principal through the one restart writer, as after a part
    ///      liquidation (the late fee the leg charged is part of the closed
    ///      segment's gross, so it is never carried as credit); a leg too small
    ///      for the interest leaves the clock alone, so nothing is forgiven.
    ///      On an Active loan every period now covered closes. A
    ///      FallbackPending loan follows the same rule (its leg was booked
    ///      through the interest booking), so a cure charges only what the
    ///      match did not pay.
    function _applyLeg(LibVaipakam.Storage storage s, uint256 loanId, Leg memory leg) private {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (leg.principal > 0) {
            LibInterestLedger.reducePrincipal(s, loan, leg.principal, leg.full ? 0 : leg.principal);
        }
        if (leg.full) return;
        if (leg.interestPaid) LibInterestLedger.restartAccrual(loan, leg.segmentGross + leg.lateFee);
        if (loan.status == LibVaipakam.LoanStatus.Active) LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true);
    }

    /// @dev Internal helper for `triggerInternalMatchLiquidation` —
    ///      reverts `InternalMatchLtvBelowFloor` when the loan's
    ///      current LTV hasn't reached its snapshotted liquidation
    ///      threshold. Illiquid loans (LTV math reverts) revert
    ///      `IlliquidLoanNoRiskMath` from inside `calculateLTV`.
    function _requireLtvAboveFloor(uint256 loanId) private view {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        uint256 floor = uint256(loan.liquidationLtvBpsAtInit);
        uint256 currentLtv = RiskFacet(address(this)).calculateLTV(loanId);
        if (currentLtv < floor) {
            revert InternalMatchLtvBelowFloor(loanId, currentLtv, floor);
        }
    }

    /// @dev EC-003 Phase 1 — status-aware leg gate. Active legs go through
    ///      the LTV-floor check (which implicitly requires a fresh oracle
    ///      via `calculateLTV`). FallbackPending legs skip the LTV check
    ///      (they're past the threshold by definition — they reached
    ///      FallbackPending only because at-fallback liquidation already
    ///      tried and failed) and instead only need the oracle to be
    ///      priceable for BOTH the principal and collateral assets, since
    ///      internal match settles at oracle price.
    function _gateMatchableLeg(uint256 loanId) private view {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status == LibVaipakam.LoanStatus.FallbackPending) {
            _assertOraclePriceable(loan.principalAsset);
            _assertOraclePriceable(loan.collateralAsset);
            // #1566 slice 2 — a legacy Diamond-held fallback row (written by
            // pre-slice-2 code) reads as an empty row, so the matchable check
            // below would refuse it under a misleading name. Refuse it by name
            // first (`FallbackCustodyNotVaultHeld`; owner decision O1 = A, no
            // migration). `_consumeLeg` re-checks the paying loan on every
            // path, this gate's included.
            LibFallbackCustody.requireVaultHeld(loanId);
            // #591 — a topped-up FallbackPending leg is no longer excluded.
            // The match sizes its contribution against the fallback custody
            // row only (`_matchable`) and `_settleFallbackOrTransition-
            // PostMatch` leaves the top-up with the borrower side, so the
            // draw stays bounded by the row it debits.
            //
            // #591 (Codex #605 P1) — but a leg whose row is exhausted (an
            // earlier partial match consumed it) has NOTHING to match. Reject
            // it before any funds move — otherwise it would receive a one-sided
            // match draining the counterparty.
            if (LibVaipakam.internalMatchableCollateral(loanId) == 0) {
                revert InternalMatchNoMatchableCollateral(loanId);
            }
        } else {
            // #2322 — an Active leg with a live swap-to-repay intent has
            // nothing matchable (`internalMatchableCollateral` answers 0);
            // refuse it before any funds move rather than draw on collateral
            // committed to the auction or pledged behind its settlement.
            if (LibVaipakam.internalMatchableCollateral(loanId) == 0) {
                revert InternalMatchNoMatchableCollateral(loanId);
            }
            _requireLtvAboveFloor(loanId);
        }
    }

    /// @dev EC-003 Phase 1 — reverts `InternalMatchAssetUnpriceable` when
    ///      the oracle stack can't return a fresh, trusted price for
    ///      `asset`: `tryGetAssetPrice` must return `ok=true` and the price
    ///      must be non-zero. The `getAssetPrice` view this delegates to
    ///      runs the full Soft 2-of-N secondary quorum on its way back, so
    ///      quorum disagreement surfaces as `ok=false` here and the match
    ///      refuses, as it does on a missing price. Either way nothing
    ///      settles. (`LibFallback.tryOracleRate`, the at-fallback gate,
    ///      reports the two differently because a missing price there
    ///      sends the collateral to the lender and a distrusted one must
    ///      not — #666.)
    function _assertOraclePriceable(address asset) private view {
        (bool ok, uint256 price, ) = OracleFacet(address(this)).tryGetAssetPrice(asset);
        if (!ok || price == 0) revert InternalMatchAssetUnpriceable(asset);
    }

    /// @dev EC-003 Phase 1 — small predicate keeping the status-set
    ///      widening logic in one place so the gate body in
    ///      `triggerInternalMatchLiquidation` stays scannable.
    function _isMatchableStatus(LibVaipakam.LoanStatus status) private pure returns (bool) {
        return status == LibVaipakam.LoanStatus.Active ||
               status == LibVaipakam.LoanStatus.FallbackPending;
    }

    /// @dev #577 — retain an Active full-internal-match RESIDUAL so it's
    ///      retrievable by the current borrower-position NFT holder rather
    ///      than tombstoned + freed. At the call site the loan's debt is
    ///      zero (full match) and `loan.collateralAmount` holds the
    ///      over-collateralization residual, still liened in
    ///      `loan.borrower`'s vault (the pre-withdraw decrement left the
    ///      lien at exactly the residual). Record a `borrowerClaims` row +
    ///      KEEP the lien; `ClaimFacet.claimAsBorrower` (which accepts
    ///      `InternalMatched`) releases the lien atomically at claim and
    ///      routes the residual to the rightful NFT owner — the same
    ///      anti-drain release-at-claim flow proper closes use. An
    ///      exactly-collateralized match (residual 0) tombstones the
    ///      already-zero lien cleanly. ERC-20 collateral only (NFT-rental
    ///      loans never internal-match-liquidate; the lien is ERC-20-gated
    ///      per D-1).
    function _retainInternalMatchResidual(LibVaipakam.Loan storage loan) private {
        if (loan.collateralAmount == 0) {
            LibEncumbrance.releaseCollateralLien(loan.id);
            return;
        }
        LibVaipakam.storageSlot().borrowerClaims[loan.id] = LibVaipakam.ClaimInfo({
            asset: loan.collateralAsset,
            amount: loan.collateralAmount,
            assetType: loan.collateralAssetType,
            tokenId: loan.collateralTokenId,
            quantity: loan.collateralQuantity,
            claimed: false
        });
        // Lien intentionally retained — released inside `claimAsBorrower`.
    }

    /// @dev #3819 — close an Active loan the match left with debt and no
    ///      collateral (its own collateral was the binding limit and its debt
    ///      is worth more: under water, or within the matcher's fee of it). It
    ///      closes in the match, the way a forced sale that sold everything and
    ///      fell short closes a loan:
    ///      - the principal left is written off (the ledger keeps it owed, so
    ///        the holder's claim ranks it first) and stated on the #2427 record
    ///        as `principalUnpaid`, which is how a reader tells this close from
    ///        a full one;
    ///      - the lender's claim is what the match paid: the leg's principal is
    ///        held for the lender position (its interest and late fee were
    ///        already held by the interest booking), and any collateral dust
    ///        the value rounding left goes to the lender as the claim row;
    ///      - the loan becomes `InternalMatched`, so nothing can match, repay
    ///        or liquidate it afterwards, and the borrower has no claim.
    function _closeExhausted(LibVaipakam.Loan storage loan, uint256 lenderProceeds) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 unpaid = loan.principal;
        LibInterestLedger.writeOffPrincipal(s, loan);
        if (lenderProceeds > 0) {
            // #3760 — through the one lender-side writer: an open advance
            // takes its part; the held store and the reservation carry the
            // holder's.
            lenderProceeds = LibLenderSide.addHeld(s, loan.id, loan.principalAsset, lenderProceeds);
            LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
            if (loan.principalAsset == s.vpfiToken) {
                LibEncumbrance.encumberLenderProceeds(loan.id, loan.lender, loan.principalAsset, lenderProceeds);
            }
        }
        uint256 dust = loan.collateralAmount;
        if (dust > 0) {
            // The dust leaves the borrower's lien for the lender's vault, where
            // it waits for the lender-position holder's claim.
            LibEncumbrance.decrementCollateralLien(loan.id, dust);
            LibSanctionedLock.beginMoveOut(s, loan.borrower);
            LibDelivery.requireFull(
                loan.collateralAsset,
                dust,
                LibVaultOutflow.toClaimCustody(
                    loan.borrower, LibVaultOutflow.ERC20, loan.collateralAsset, 0, dust,
                    loan.id, loan.lenderTokenId, OutflowReason.LIQUIDATION
                )
            );
            LibSanctionedLock.endMoveOut(s);
            LibLoanCollateral.reduce(loan, dust);
        }
        LibEncumbrance.releaseCollateralLien(loan.id);
        // #3760 — the final row through the one writer: the loan ends here, so
        // an open advance closes, taking its part of the dust in kind and
        // stating anything still unpaid as its shortfall.
        uint256 dustKept = LibLenderSide.setFinal(s, loan.id, LibVaipakam.ClaimInfo({
            asset: dust > 0 ? loan.collateralAsset : loan.principalAsset,
            amount: dust,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
        // VPFI has a user-facing exit from the vault: reserve the holder's
        // part of the dust until the claim (the advance's part is reserved by
        // the host under its own lien).
        if (dust > 0 && loan.collateralAsset == s.vpfiToken) {
            LibEncumbrance.encumberLenderProceeds(loan.id, loan.lender, loan.collateralAsset, dustKept);
        }
        // #1132 — both holders' fail-closed markers at the terminal host.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalize.selector,
                loan.id,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.InternalMatched
            ),
            bytes4(0)
        );
        LibOwedAtInternalMatch.onClose(s, loan, unpaid);
        // #1067 — a liquidation-class terminal: the borrower forfeits its
        // reward entry durably, in the same transaction or not at all.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(InteractionRewardsFacet.liquidationRewardClose.selector, loan.id),
            IVaipakamErrors.RewardHookCallFailed.selector
        );
    }

    /// @dev EC-003 Phase 1 / EC-007 — post-settlement housekeeping for a
    ///      loan whose principal was reduced by an internal match.
    ///      Handles three cases:
    ///        1. Loan was Active and is now fully matched (`principal == 0`)
    ///           → transition Active → InternalMatched (existing B.2 path).
    ///           Active partial matches stay Active — a no-op here.
    ///        2. Loan was FallbackPending and the leg cleared its interest,
    ///           late fee and principal → the fallback ends as a cure would
    ///           end it (design ruling 2026-12-01): FallbackPending →
    ///           InternalMatched, no fallback bonus. The lender
    ///           was made whole in principal asset via `_payLeg`. The
    ///           residual collateral (the remaining fallback custody row
    ///           plus any top-up) is already in the borrower's vault under
    ///           the lien (#1566 slice 2), so nothing moves: the snapshot is
    ///           neutralised, the row returns to the ordinary pledge
    ///           (`ReturnedToPledge`) and the residual becomes the borrower
    ///           claim. The treasury took its ordinary share of the leg's
    ///           interest at the leg; its at-fallback entitlement is dropped
    ///           with the snapshot, as at a cure.
    ///        3. Loan was FallbackPending and is still partially open
    ///           (`principal > 0`) → stays FallbackPending. The residual row
    ///           stays in the borrower's vault under the lien (`_consumeLeg`
    ///           already debited the consumed slice from both). The snapshot
    ///           stays `active` and describes that row: rescale its
    ///           reference fields + the claim records to the surviving row,
    ///           the borrower slice absorbing the floor remainder so the
    ///           snapshot total equals the row exactly (K5). A later match
    ///           OR claim resolves the row via the standard snapshot-driven
    ///           path (`FallbackCustodyFacet.disposeFallbackCustody`, vault →
    ///           vaults) — exactly as a fresh, smaller FallbackPending loan
    ///           would.
    /// @param collateralConsumed What this loan's collateral paid the leg it
    ///        funded (that leg's debt plus the matcher's fee).
    /// @param leg This loan's own leg (#3819). The lender proceeds it put
    ///        into `loan.lender`'s vault directly are its principal part (its
    ///        interest and late fee were booked through the one interest
    ///        booking, held for the lender position there), whatever the
    ///        loan's status. On a FULL match they are
    ///        recorded as a `lenderClaims` row (#585) so the CURRENT
    ///        lender-position-NFT holder claims them through the standard
    ///        lender-claim path; on a partial match they accumulate into
    ///        `heldForLender` (#585) for the eventual terminal claim.
    function _settleFallbackOrTransitionPostMatch(
        LibVaipakam.Loan storage loan,
        uint256 collateralConsumed,
        Leg memory leg
    ) private {
        uint256 lenderProceeds = leg.principal;
        LibVaipakam.LoanStatus status = loan.status;

        // Active branch — same shape as the original B.2 code.
        // #569 §4.4 (2026-06-13) — the lien DECREMENT for the consumed
        // collateral happens in `_consumeLeg`, BEFORE the `_payLeg`
        // withdraw in `_executeMatch` (the
        // chokepoint guard reads the lien at withdraw time, so a
        // post-withdraw decrement reverted every internal match — Codex
        // #571 P1).
        // Here we only tombstone the now-zeroed lien on a full close.
        if (status == LibVaipakam.LoanStatus.Active) {
            if (loan.principal == 0) {
                // #1132 (S10 central enforcement) — route the Active→InternalMatched
                // terminal through the `terminalize` host so both holders'
                // fail-closed markers are recorded there (the standalone
                // lender/borrower registers below were folded into this call).
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.terminalize.selector,
                        loan.id,
                        LibVaipakam.LoanStatus.Active,
                        LibVaipakam.LoanStatus.InternalMatched
                    ),
                    bytes4(0)
                );
                // #2427 — the step closed the loan from `Active`: stamp what
                // internal matching cleared from it (no-op when incomplete).
                LibOwedAtInternalMatch.onClose(LibVaipakam.storageSlot(), loan, 0);
                // #1067 — DURABLE liquidation reward forfeit: an internal match
                // is a liquidation-class terminal, so close the reward entries
                // here (borrower forfeits durably, lender keeps). Stamping it now
                // is the one item no status fallback can cover — a later
                // ClaimFacet `InternalMatched → Settled` would otherwise drop the
                // status-derived forfeit and pay the liquidated borrower (Codex
                // #1061 P1). Bubbling (#2739): a terminal transition closes
                // its reward entry in the same transaction or reverts.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        InteractionRewardsFacet.liquidationRewardClose.selector,
                        loan.id
                    ),
                    IVaipakamErrors.RewardHookCallFailed.selector
                );
                // #577 — a full internal-match closes the loan, but an
                // OVER-collateralized loan leaves a residual
                // (`loan.collateralAmount`) still in `loan.borrower`'s
                // vault, liened (the pre-withdraw decrement left the lien
                // at exactly the residual). Retain it as a borrowerClaims
                // row + KEEP the lien instead of tombstoning it — see
                // `_retainInternalMatchResidual`. The earlier code released
                // the lien on the (false) assumption the decrement always
                // zeroed it; for the over-collateralized case that freed
                // the residual with no claim path (stranded, and drainable
                // by a transferred-away `loan.borrower`).
                _retainInternalMatchResidual(loan);
                // #585 — the lender's matched proceeds were deposited into
                // `loan.lender`'s vault by `_payLeg` but, on a full
                // close, no claim row existed: a transferred-away lender
                // position could not extract them (and the stored lender
                // can't either — protocol-tracked balances have no
                // user-facing withdraw), stranding the funds and leaving
                // the loan stuck `InternalMatched`. Record the proceeds as
                // a standard lender claim so the CURRENT lender-position-NFT
                // holder claims them via `claimAsLender` (NFT-owner-gated,
                // sanctions-checked), which also burns the lender NFT and
                // settles the loan once the borrower side clears.
                // #3760 — through the one lender-side writer; the holder's part
                // is what the row keeps and what is reserved below.
                lenderProceeds = LibLenderSide.setFinal(LibVaipakam.storageSlot(), loan.id, LibVaipakam.ClaimInfo({
                    asset: loan.principalAsset,
                    amount: lenderProceeds,
                    assetType: LibVaipakam.AssetType.ERC20,
                    tokenId: 0,
                    quantity: 0,
                    claimed: false
                }));
                // #998 S10 (#1006 / #1132) — both holders' fail-closed markers
                // (lender for the `lenderClaims` row above, borrower for any
                // `_retainInternalMatchResidual` over-collateralized residual) are
                // recorded centrally at the `InternalMatched` transition (terminalize).
                // #585 — if the proceeds are VPFI, reserve them against the
                // unstake path (`withdrawVPFIFromVault`) so the stored
                // lender can't front-run the holder's claim. Released in
                // `ClaimFacet._claimAsLenderImpl` just before the payout.
                if (loan.principalAsset == LibVaipakam.storageSlot().vpfiToken) {
                    LibEncumbrance.encumberLenderProceeds(
                        loan.id, loan.lender, loan.principalAsset, lenderProceeds
                    );
                }
            } else if (leg.exhausted) {
                _closeExhausted(loan, lenderProceeds);
            } else if (lenderProceeds > 0) {
                // #585 P1 (Codex round-2) — PARTIAL internal match: the loan
                // stays Active with reduced principal, but `_payLeg`
                // already paid THIS leg's proceeds into the lender's vault.
                // Accumulate them into `heldForLender` so the eventual
                // terminal claim (a later full match, repay, or default)
                // pays the CURRENT lender-position holder the SUM of every
                // partial leg — not just the final one. The full-match
                // branch above records only the FINAL leg in `lenderClaims`;
                // `heldForLender` carries the priors and survives a later
                // RepayFacet `lenderClaims` overwrite because `claimAsLender`
                // pays `lenderClaims + heldForLender`. (Per-loan
                // `heldForLender` is the same accumulator Preclose uses; the
                // adds compose.)
                LibVaipakam.Storage storage sa = LibVaipakam.storageSlot();
                lenderProceeds = LibLenderSide.addHeld(sa, loan.id, loan.principalAsset, lenderProceeds);
                // #998 S10 (#1006) — a PARTIAL internal match parks this leg's
                // lender proceeds into `heldForLender` for a LATER terminal claim.
                // The match is HF-gated (oracle up here), so record the frozen
                // marker now if the current lender holder is flagged — a later
                // terminal/claim can run during an oracle outage, when the flag
                // could not be confirmed.
                LibSanctionedLock.recordFrozenClaimantForLoan(sa, loan, true);
                if (loan.principalAsset == sa.vpfiToken) {
                    LibEncumbrance.encumberLenderProceeds(
                        loan.id, loan.lender, loan.principalAsset, lenderProceeds
                    );
                }
            }
            return;
        }

        // FallbackPending branch.
        if (status == LibVaipakam.LoanStatus.FallbackPending) {
            LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

            // #591 / #1566 slice 2 — top-up-aware split. A FallbackPending
            // loan's collateral is all in `loan.borrower`'s vault under ONE
            // lien (`s.loanCollateralLien[id]`), in two parts:
            //   row   = the fallback custody row (`fallbackVaultCustody`),
            //           already debited by `_consumeLeg` for this match. The
            //           match only ever draws from it (sized by `_matchable`).
            //   topUp = the AddCollateral top-ups, liened on arrival and
            //           never matched: the lien in excess of the row, read
            //           through `LibVaipakam.fallbackTopUp` (the one home of
            //           that subtraction). `_consumeLeg` decremented the lien
            //           by exactly what it debited from the row, so the match
            //           leaves the excess unchanged.
            // `loan.collateralAmount` already reflects this match's decrement
            // and equals `row + topUp`.
            uint256 row = LibFallbackCustody.held(loan.id);
            uint256 topUp = LibVaipakam.fallbackTopUp(loan.id);

            // Full when the leg cleared the interest, late fee and principal:
            // the fallback ends as a cure ends it, with no bonus (design ruling
            // 2026-12-01). A part leg always leaves principal ({_split}).
            if (leg.full) {
                // Full rescue. Lender was made whole in principal asset
                // via `_payLeg`. The residual (`row + topUp`) is already
                // in the borrower's vault under the lien (#1566 slice 2), so
                // nothing moves. Treasury's at-fallback cut is dropped with
                // the snapshot, as at a cure.
                //
                // #585 — record the matched proceeds as a lender claim
                // (REPLACING the prior `delete`, which left a transferred
                // lender position with no way to extract the funds
                // `_payLeg` deposited into `loan.lender`'s vault). This
                // overwrites any stale at-fallback snapshot lender claim
                // with the match proceeds owed to the current holder.
                lenderProceeds = LibLenderSide.setFinal(s, loan.id, LibVaipakam.ClaimInfo({
                    asset: loan.principalAsset,
                    amount: lenderProceeds,
                    assetType: LibVaipakam.AssetType.ERC20,
                    tokenId: 0,
                    quantity: 0,
                    claimed: false
                }));
                // #998 S10 (#1006 / #1132) — both holders' fail-closed markers are
                // recorded centrally at the `InternalMatched` transition (terminalize).
                // #585 — VPFI proceeds reservation (see the Active branch).
                if (loan.principalAsset == s.vpfiToken) {
                    LibEncumbrance.encumberLenderProceeds(
                        loan.id, loan.lender, loan.principalAsset, lenderProceeds
                    );
                }
                if (loan.collateralAmount > 0) {
                    // #577 / #591 — retain the residual as a drain-protected
                    // borrowerClaims row owed to the current borrower-position
                    // NFT holder (not freely withdrawable by a transferred-away
                    // `loan.borrower`).
                    //
                    // #1566 slice 2 — the residual (`row + topUp ==
                    // loan.collateralAmount`) is already in the borrower's
                    // vault under a lien of exactly that size, so nothing
                    // moves and nothing is re-liened; `claimAsBorrower`
                    // releases the lien and routes the residual to the
                    // rightful NFT owner. (The former Diamond-to-vault deposit
                    // of the residual and its lien increment would now pay it
                    // twice and double the lien.)
                    s.borrowerClaims[loan.id] = LibVaipakam.ClaimInfo({
                        asset: loan.collateralAsset,
                        amount: loan.collateralAmount,
                        assetType: loan.collateralAssetType,
                        tokenId: loan.collateralTokenId,
                        quantity: loan.collateralQuantity,
                        claimed: false
                    });
                    // #998 S10 (#1006 / #1132) — the borrower-side fail-closed
                    // marker is recorded centrally at the `InternalMatched`
                    // transition below (terminalize).
                } else {
                    delete s.borrowerClaims[loan.id];
                    // Nothing is left to protect: tombstone the zero lien, as
                    // `_retainInternalMatchResidual` does for an Active leg.
                    // Since slice 2 the entry lien is live through the episode
                    // (it used to be released at fallback entry), so without
                    // this a zero-amount lien would outlive the loan.
                    LibEncumbrance.releaseCollateralLien(loan.id);
                }
                s.fallbackSnapshot[loan.id].active = false;
                // The episode is over: return the custody row (0 when the
                // match consumed all of it) to the ordinary pledge with its
                // `ReturnedToPledge` row move. After the snapshot is retired,
                // so the custody discriminator never reads this unscaled
                // snapshot against the debited row.
                LibFallbackCustody.returnToPledge(loan.id);
                // #1067 — DURABLE liquidation reward forfeit: an internal match
                // is a liquidation-class terminal, so close the reward entries
                // here (borrower forfeits durably, lender keeps). Stamping it now
                // is the one item no status fallback can cover — a later
                // ClaimFacet `InternalMatched → Settled` would otherwise drop the
                // status-derived forfeit and pay the liquidated borrower (Codex
                // #1061 P1). Bubbling (#2739): a terminal transition closes
                // its reward entry in the same transaction or reverts.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        InteractionRewardsFacet.liquidationRewardClose.selector,
                        loan.id
                    ),
                    IVaipakamErrors.RewardHookCallFailed.selector
                );
                // #1132 (S10 central enforcement) — route through the terminalize
                // host (both holders' markers recorded there).
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.terminalizeFromAny.selector,
                        loan.id,
                        LibVaipakam.LoanStatus.InternalMatched
                    ),
                    bytes4(0)
                );
                return;
            }

            // #585 P1 (Codex round-2) — a PARTIAL fallback rescue paid THIS
            // leg's matched proceeds (principal asset) into the lender's
            // vault via `_payLeg`. The scaled snapshot below tracks only
            // the REMAINING collateral residual, so accumulate the matched
            // proceeds into `heldForLender` (the priors-carrier) — the
            // eventual terminal claim then pays the current lender holder
            // BOTH the matched principal and the residual. See the Active
            // partial branch.
            if (lenderProceeds > 0) {
                lenderProceeds = LibLenderSide.addHeld(s, loan.id, loan.principalAsset, lenderProceeds);
                // #998 S10 (#1006) — same as the Active partial branch: record the
                // frozen marker now (match is HF-gated, oracle up) since these
                // held proceeds are claimed at a LATER terminal that can run during
                // an outage.
                LibSanctionedLock.recordFrozenClaimantForLoan(s, loan, true);
                if (loan.principalAsset == s.vpfiToken) {
                    LibEncumbrance.encumberLenderProceeds(
                        loan.id, loan.lender, loan.principalAsset, lenderProceeds
                    );
                }
            }

            // Partial rescue. Loan stays FallbackPending with reduced
            // principal + collateralAmount. The residual row stays in the
            // borrower's vault under the lien (#1566 slice 2; `_consumeLeg`
            // already debited the consumed slice from the row and the lien),
            // so the snapshot stays `active` and continues to describe it.
            // Rescale the snapshot's reference fields + the claim records to
            // the surviving row so a later match or claim sees a
            // self-consistent, smaller FallbackPending loan.
            //
            // #591 — the snapshot describes ONLY the row (the at-fallback
            // collateral); the top-up is tracked by the lien and is owed to
            // the borrower untouched. So scale by the consumed fraction of
            // the ROW, not of `loan.collateralAmount` (which includes the
            // top-up):
            //   newCollat = row                       (row after this match)
            //   oldCollat = row + collateralConsumed  (row before == the
            //                                          snapshot total, K5)
            // The top-up's share of the lien is left UNTOUCHED below.
            uint256 oldCollat = row + collateralConsumed;
            uint256 newCollat = row;

            // #591 (Codex #605 round-2 P1) — if THIS partial match consumed the
            // ENTIRE custody row (`row == 0`) while a top-up is still live,
            // the fallback's liquidatable collateral is fully gone and only
            // the borrower's top-up remains. The snapshot-driven fallback
            // claim path distributes only the row, so scaling the snapshot to
            // 0 would strand the top-up. Resolve TERMINALLY,
            // reusing the proven full-rescue mechanism: record the top-up as a
            // drain-protected `borrowerClaims` (paid from the borrower vault to
            // the CURRENT position holder by `claimAsBorrower`, which releases
            // the lien), clear the snapshot, forfeit the borrower LIF, and
            // transition to InternalMatched. The matched proceeds are already in
            // `heldForLender` (above); the remaining principal is written off as
            // the lender's fallback shortfall — the liquidatable collateral is
            // exhausted, so nothing more is recoverable. (`topUp == 0` keeps the
            // pre-existing non-topped-up behaviour: fall through and scale to 0.)
            //
            // #3819 — the same close when this loan's own row was what bounded
            // the match (`leg.exhausted`): the match used the row up to the
            // value rounding's dust while part of the snapshot's lender due is
            // still owed. Left FallbackPending, the loan would carry a dust
            // row and an unpaid due with nothing to recover them from. The
            // dust goes to the lender's claim (lender first), the top-up (if
            // any) to the borrower's, and the rest of the due is written off.
            if ((row == 0 && topUp > 0) || leg.exhausted) {
                // What the close leaves unpaid, stated apart: what a cure would
                // still charge (principal, unpaid interest and any late fee; the
                // leg has already been applied) and the principal alone. No
                // fallback bonus: a match pays none (design ruling 2026-12-01).
                (uint256 owedLeft, , , ) = _owed(loan);
                LibOwedAtInternalMatch.onFallbackShortfall(loan, owedLeft, loan.principal);
                if (row > 0) {
                    LibFallbackCustody.debit(loan.id, row, LibFallbackCustody.Move.ToLender, loan.lender);
                    LibEncumbrance.decrementCollateralLien(loan.id, row);
                    LibSanctionedLock.beginMoveOut(s, loan.borrower);
                    LibDelivery.requireFull(
                        loan.collateralAsset,
                        row,
                        LibVaultOutflow.toClaimCustody(
                            loan.borrower, LibVaultOutflow.ERC20, loan.collateralAsset, 0, row,
                            loan.id, loan.lenderTokenId, OutflowReason.LIQUIDATION
                        )
                    );
                    LibSanctionedLock.endMoveOut(s);
                    LibLoanCollateral.reduce(loan, row);
                    if (loan.collateralAsset == s.vpfiToken) {
                        LibEncumbrance.encumberLenderProceeds(loan.id, loan.lender, loan.collateralAsset, row);
                    }
                }
                if (topUp > 0) {
                    s.borrowerClaims[loan.id] = LibVaipakam.ClaimInfo({
                        asset: loan.collateralAsset,
                        amount: topUp,
                        assetType: LibVaipakam.AssetType.ERC20,
                        tokenId: 0,
                        quantity: 0,
                        claimed: false
                    });
                } else {
                    delete s.borrowerClaims[loan.id];
                    // Nothing is left under the lien: tombstone it.
                    LibEncumbrance.releaseCollateralLien(loan.id);
                }
                // #998 S10 (#1006 / #1132) — the borrower-side fail-closed marker
                // is recorded centrally at the `InternalMatched` transition below
                // (terminalize). The lender held-credit marker for this partial
                // leg was already stamped at the `heldForLender +=` above.
                // The matched proceeds already exited; the lender's collateral
                // claim is the row's dust (zero when the row is empty).
                // #3760 — through the one lender-side writer.
                LibLenderSide.setFinal(s, loan.id, LibVaipakam.ClaimInfo({
                    asset: loan.collateralAsset,
                    amount: row,
                    assetType: LibVaipakam.AssetType.ERC20,
                    tokenId: 0,
                    quantity: 0,
                    claimed: false
                }));
                // Fallback shortfall written off — loan terminal. #1808 — the
                // owed principal is kept, so a seller claim on this loan still
                // ranks behind the holder's principal.
                LibInterestLedger.writeOffPrincipal(s, loan);
                s.fallbackSnapshot[loan.id].active = false;
                // #1067 — DURABLE liquidation reward forfeit: an internal match
                // is a liquidation-class terminal, so close the reward entries
                // here (borrower forfeits durably, lender keeps). Stamping it now
                // is the one item no status fallback can cover — a later
                // ClaimFacet `InternalMatched → Settled` would otherwise drop the
                // status-derived forfeit and pay the liquidated borrower (Codex
                // #1061 P1). Bubbling (#2739): a terminal transition closes
                // its reward entry in the same transaction or reverts.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        InteractionRewardsFacet.liquidationRewardClose.selector,
                        loan.id
                    ),
                    IVaipakamErrors.RewardHookCallFailed.selector
                );
                // #1132 (S10 central enforcement) — route through the terminalize host.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.terminalizeFromAny.selector,
                        loan.id,
                        LibVaipakam.LoanStatus.InternalMatched
                    ),
                    bytes4(0)
                );
                return;
            }

            if (oldCollat == 0 || newCollat >= oldCollat) return;

            // K5 — rescale to the surviving row with the BORROWER slice
            // absorbing the rounding remainder, so the snapshot total equals the
            // row EXACTLY: the custody discriminator (`snapshot total ==
            // row`, `LibFallbackCustody.isLegacy`) stays false and no unit is
            // left attributed to no slice.
            //
            // #3819 — lender first. The snapshot's lender due falls to what is
            // still owed of it ({_fallbackDueLeft}): the principal left, the
            // frozen interest the leg did not pay, and the bonus rescaled to the
            // principal left (the leg itself pays no bonus). The lender's
            // collateral slice follows the due still owed (rounded
            // UP, as it was sized at entry), never more than the row. So with
            // what the match already paid, the lender's side never exceeds the
            // due it had at the split. The treasury's slice follows the row or
            // the due left, whichever is lower, rounded down, and gives way to
            // the lender's; the borrower's slice is what remains. Scaling the
            // lender's slice by the row instead would let the matcher's fee,
            // paid out of this row for the other loan's leg, come out of the
            // lender's side.
            LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loan.id];
            uint256 dueBefore = snap.lenderPrincipalDue;
            (snap.lenderPrincipalDue, snap.lenderBonusDue) = _fallbackDueLeft(loan, leg);
            uint256 lenderSlice = dueBefore == 0
                ? 0
                : Math.ceilDiv(snap.lenderCollateral * snap.lenderPrincipalDue, dueBefore);
            if (lenderSlice > newCollat) lenderSlice = newCollat;
            // The treasury's slice and due fall with the row AND with the debt
            // left, whichever is lower. Scaling by the row alone would let a
            // match that paid more debt per unit of collateral than the split
            // priced (any match not at a deeply fallen price) leave the treasury
            // a share of debt that no longer exists, taken from the borrower.
            uint256 treasurySlice = _scaleDown(snap.treasuryCollateral, newCollat, oldCollat, snap.lenderPrincipalDue, dueBefore);
            uint256 treasuryDue = _scaleDown(snap.treasuryPrincipalDue, newCollat, oldCollat, snap.lenderPrincipalDue, dueBefore);
            // #4127 (design correction 2026-12-01) — the treasury's ordinary
            // cut of the interest the leg paid ({_payLeg}) is NOT netted
            // against this due. The two are different fees with different
            // payers: the fallback due is the borrower's, paid from the
            // collateral at a close-out in kind; the interest cut came out of
            // the lender's interest receipt. Netting them would hand the
            // borrower's slice an amount the lender paid. So the due and slice
            // scale with what is left only.
            if (treasurySlice > newCollat - lenderSlice) treasurySlice = newCollat - lenderSlice;
            snap.lenderCollateral = lenderSlice;
            snap.treasuryCollateral = treasurySlice;
            snap.borrowerCollateral = newCollat - lenderSlice - treasurySlice;
            snap.treasuryPrincipalDue = treasuryDue;

            LibLenderSide.setFinalAmount(s, loan.id, snap.lenderCollateral);
            LibVaipakam.ClaimInfo storage borrowerClaim = s.borrowerClaims[loan.id];
            borrowerClaim.amount = snap.borrowerCollateral;
            borrowerClaim.claimed = snap.borrowerCollateral == 0;
        }
    }

    /// @dev What a FallbackPending loan's snapshot lender due is after its
    ///      part leg (design ruling 2026-12-01): the principal left, the frozen
    ///      interest the leg did not pay, and the fallback bonus rescaled to
    ///      the principal left (rounded up: the bonus is the lender's). The leg
    ///      pays no bonus, so the bonus falls only with the principal it is
    ///      sized on. Read after {_applyLeg}, so `loan.principal` is the
    ///      principal left and the principal before is that plus the leg's
    ///      principal. The snapshot holds the due as principal + frozen
    ///      interest + bonus; a due below the principal fails closed (the
    ///      subtraction reverts) rather than being read two ways.
    function _fallbackDueLeft(LibVaipakam.Loan storage loan, Leg memory leg)
        private
        view
        returns (uint256 dueLeft, uint256 bonusLeft)
    {
        LibVaipakam.FallbackSnapshot storage snap = LibVaipakam.storageSlot().fallbackSnapshot[loan.id];
        uint256 principalBefore = loan.principal + leg.principal;
        uint256 rest = snap.lenderPrincipalDue - principalBefore;
        uint256 bonus = snap.lenderBonusDue < rest ? snap.lenderBonusDue : rest;
        uint256 frozen = rest - bonus;
        uint256 paidInterest = leg.charge - leg.lateFee;
        frozen = frozen > paidInterest ? frozen - paidInterest : 0;
        bonusLeft = principalBefore == 0 ? 0 : Math.ceilDiv(bonus * loan.principal, principalBefore);
        dueLeft = loan.principal + frozen + bonusLeft;
    }

    /// @dev `amount` scaled down by the lower of two fractions: the row left
    ///      (`rowLeft / rowBefore`) and the lender due left
    ///      (`dueLeft / dueBefore`), rounded down. A zero `dueBefore` reads as
    ///      no due fraction, so only the row's applies.
    function _scaleDown(
        uint256 amount,
        uint256 rowLeft,
        uint256 rowBefore,
        uint256 dueLeft,
        uint256 dueBefore
    ) private pure returns (uint256 scaled) {
        scaled = (amount * rowLeft) / rowBefore;
        if (dueBefore != 0) {
            uint256 byDue = (amount * dueLeft) / dueBefore;
            if (byDue < scaled) scaled = byDue;
        }
    }

    /// @dev EC-003 Phase 3 — auto-dispatch helper. Called from every
    ///      external-liquidation entry-point (`triggerLiquidation`,
    ///      `triggerDefault`, `claimAsLenderWithRetry`) BEFORE the
    ///      external-aggregator path so that any opposing-direction
    ///      internal-match candidate gets settled at oracle price
    ///      (zero aggregator slippage) first.
    ///
    ///      Returns `true` iff the auto-dispatch fired and the
    ///      caller should NOT fall through to the external path.
    ///      Returns `false` when:
    ///        - the kill-switch is off,
    ///        - no opposing candidate exists in the asset-pair index,
    ///        - the candidate fails the per-leg gates (oracle
    ///          priceability + Active-leg LTV-floor) — all already
    ///          filtered by `hasInternalMatchCandidate`.
    ///        - the match was refused because a leg delivered short
    ///          (#2625 item 3; `InternalMatchRefusedShortDelivery` names
    ///          the token). Nothing moved, and the caller's own path runs.
    ///
    ///      The matcher fee is paid to `matcher` — which the
    ///      outer entry-point MUST pass as its own `msg.sender`. It
    ///      cannot be derived from `msg.sender` here: this function
    ///      runs inside an `onlyDiamondInternal` cross-facet call, so
    ///      `msg.sender` is `address(this)` (the Diamond). Threading
    ///      the beneficiary explicitly keeps the incentive flowing to
    ///      the keeper / lender who triggered settlement instead of
    ///      stranding it on the Diamond.
    /// @param loanId  The loan being liquidated / claimed.
    /// @param matcher The per-leg fee beneficiary — the
    ///        `msg.sender` of the outer `triggerLiquidation` /
    ///        `triggerDefault` / `claimAsLender*` call.
    function attemptInternalMatchAutoDispatch(uint256 loanId, address matcher)
        external
        onlyDiamondInternal
        returns (bool dispatched)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.protocolCfg.internalMatchEnabled) return false;

        // #817 — a sanctioned matcher does NOT skip the dispatch (that would let
        // a flagged caller degrade settlement: an empty/failing `adapterCalls`
        // on the fall-through external path could push an internally-matchable
        // loan into FallbackPending). Instead the objective internal match still
        // runs and the fee is denied to the flagged matcher inside
        // `_executeMatch` (the incentive is zeroed, folding it into the
        // honest lender's share). See the `isSanctionedAddress(matcher)` guard
        // there. The explicit `triggerInternalMatchLiquidation` entry still
        // reverts a sanctioned `msg.sender` (the caller chose that path purely
        // to earn the incentive); only this auto-dispatch path keeps going.

        (bool found, uint256 candidateId) = MetricsFacet(address(this))
            .hasInternalMatchCandidate(loanId);
        if (!found) return false;

        // #591 — topped-up FallbackPending legs are no longer skipped here.
        // `_executeMatch` sizes each leg against its fallback custody
        // row only (`_matchable`) and the post-match settlement leaves the
        // top-up with the borrower side, so the auto-dispatch match is safe
        // for topped-up legs on either side.
        //
        // #591 (Codex #605 P1) — but skip (non-fatally) if THIS loan has
        // nothing matchable (a FallbackPending row a prior partial match
        // exhausted, or a live swap-to-repay intent): a match would be
        // one-sided. The candidate side is already filtered for the same
        // condition by `hasInternalMatchCandidate`. Returning false lets the
        // caller fall through to its normal fallback-claim / external path.
        // #1566 slice 2 — a legacy Diamond-held row also reads as empty and
        // is skipped here; the fallback-claim path it falls through to
        // refuses it by name in `FallbackCustodyFacet`
        // (`FallbackCustodyNotVaultHeld`).
        if (LibVaipakam.internalMatchableCollateral(loanId) == 0) return false;

        // Settlement. `hasInternalMatchCandidate` has already filtered
        // candidates by status (Active or FallbackPending), oracle
        // priceability (both assets), and — for Active candidates —
        // LTV-floor eligibility. The caller-loan side has been
        // gated by the outer entry-point (HF<1 for triggerLiquidation,
        // time-default conditions for triggerDefault, FallbackPending
        // status for claim-time retry). `_executeMatch` runs
        // the partial-match α math + per-leg settlement + post-match
        // snapshot scaling + lifecycle transition.
        //
        // #2625 item 3 — the match runs behind a self-call so a leg that
        // delivers short (`TokenDeliveryShort`) unwinds the match ALONE: the
        // refusal is reported and this loan falls through to its own
        // liquidation / default / claim path, which pays the lender first.
        // Only that one refusal is caught. Any other revert, including an
        // out-of-gas one with no data, is re-raised, so a caller cannot starve
        // the call to skip a match the protocol would otherwise make.
        try this.executeAutoDispatchMatch(loanId, candidateId, matcher) {
            return true;
        } catch (bytes memory reason) {
            // casting to 'bytes4' is safe because only the leading selector is
            // compared; shorter data reads zero-padded and fails the match.
            // forge-lint: disable-next-line(unsafe-typecast)
            if (bytes4(reason) != IVaipakamErrors.TokenDeliveryShort.selector) {
                LibRevert.bubbleOnFailure(false, reason, "executeAutoDispatchMatch");
            }
            (address asset, uint256 requested, uint256 received) = _decodeShortDelivery(reason);
            emit InternalMatchRefusedShortDelivery(loanId, candidateId, asset, requested, received);
            // No internal match can settle this pair, so the priority window
            // stops holding the loan for one: inside the band the caller's
            // own liquidation runs now instead of reverting
            // `InternalMatchOnlyBand` (Codex #3082 r1 P1).
            LibInternalMatchPriority.markMatchRefused(loanId);
            return false;
        }
    }

    /// @notice #2625 item 3 — the auto-dispatch's match body, reached only
    ///         through {attemptInternalMatchAutoDispatch}'s self-call so a
    ///         short leg reverts this frame alone. Runs the 2-way match of
    ///         `loanId` against `candidateId` and emits
    ///         `InternalMatchExecuted`.
    /// @dev `onlyDiamondInternal`: an EOA reaching this through the Diamond
    ///      fallback would bypass every gate the outer entry points apply.
    ///      No `nonReentrant` of its own, because every caller already holds
    ///      the Diamond guard.
    /// @param loanId      The loan being liquidated / defaulted / claimed.
    /// @param candidateId The opposing loan `hasInternalMatchCandidate` chose.
    /// @param matcher     The incentive beneficiary (the outer entry point's
    ///                    `msg.sender`).
    function executeAutoDispatchMatch(uint256 loanId, uint256 candidateId, address matcher)
        external
        onlyDiamondInternal
    {
        _executeMatch([loanId, candidateId, 0], 2, matcher);
    }

    /// @dev Reads the arguments of a `TokenDeliveryShort` revert (its
    ///      selector already checked by the caller). The data is the 4-byte
    ///      selector followed by three ABI words; anything else is re-raised
    ///      as it came.
    function _decodeShortDelivery(bytes memory reason)
        private
        pure
        returns (address asset, uint256 requested, uint256 received)
    {
        if (reason.length != 4 + 3 * 32) {
            LibRevert.bubbleOnFailure(false, reason, "executeAutoDispatchMatch");
        }
        bytes memory args = new bytes(3 * 32);
        for (uint256 i; i < 3 * 32; ++i) {
            args[i] = reason[i + 4];
        }
        (asset, requested, received) = abi.decode(args, (address, uint256, uint256));
    }
}
