// src/facets/FallbackCustodyFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibFallbackCustody} from "../libraries/LibFallbackCustody.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibConsolidation} from "../libraries/LibConsolidation.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibTreasury} from "../libraries/LibTreasury.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {LibFallbackEnd} from "../libraries/LibFallbackEnd.sol";
import {LibPausable, DiamondPausable} from "../libraries/LibPausable.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";

/**
 * @title  FallbackCustodyFacet
 * @author Vaipakam Developer Team
 * @notice The one host for liquidation-fallback custody (#1566 slice 2):
 *         entering FallbackPending when a liquidation or default swap fails
 *         ({enterFallback}), the claim-time retry swap ({retryFallbackSwap}),
 *         the in-kind split distribution ({disposeFallbackCustody}), and the
 *         single read of where that custody rests ({getFallbackCustody}).
 * @dev    Why a facet of its own:
 *         - One home per rule. RiskFacet and DefaultedFacet each carried a
 *           copy of the fallback entry (`_fullCollateralTransferFallback`)
 *           whose code was identical, and ClaimFacet carried the retry swap,
 *           its soft-fail failover loop and the in-kind distribution. Each is
 *           written once, here, so the ORDER of each multi-step custody move
 *           is written in one place.
 *         - EIP-170. RiskFacet, DefaultedFacet and PrecloseFacet sit within a
 *           few hundred bytes of the limit and cannot absorb a multi-step row
 *           move (vault transfer, lien, tracked balance, event).
 *
 *         The custody rule (S2b, #2141). No user-owned asset rests in the
 *         Diamond's own balance when a transaction ends. When the swap fails,
 *         the collateral the caller withdrew into the Diamond goes straight
 *         back into `loan.borrower`'s vault, in the same transaction, under
 *         the loan's collateral lien, and the per-loan custody row (read and
 *         written only through {LibFallbackCustody}) records how much of that
 *         vault balance is the fallback episode's custody. The snapshot keeps
 *         saying WHO is owed WHAT; the row says how much of it is still there.
 *         Why the vault and not the Diamond: in the Diamond the custody is
 *         commingled with every other same-token balance the Diamond holds
 *         (other loans' fallbacks, the VPFI recycle bucket, treasury balances
 *         when the Diamond is the treasury), so one wrong accounting path pays
 *         one owner out of another's funds, and the reward backing (#1566)
 *         cannot tell user custody from protocol funds. In the borrower's
 *         vault it is isolated, protocol-tracked and locked by the lien, and
 *         the custody census can show the Diamond holds none of it.
 *
 *         Transparent movement. Every unit that enters or leaves the row is an
 *         explicit row move: {LibFallbackCustody.credit} / `debit` writes the
 *         row, emits `FallbackCustodyMoved` (move kind, counterparty, asset,
 *         amount, row after) and re-derives the VPFI fee-tier exclusion. A
 *         slice that leaves the vault always takes the same three steps in the
 *         same order ({_moveOut}): debit the row, decrement the lien by the
 *         same amount, then move the tokens. The lien drops first because the
 *         vault's withdraw guard refuses to dip into an active lien. It drops
 *         by EXACTLY the slice because whatever lien remains is what the
 *         Defaulted fold later records as collateral owed to the borrower: a
 *         lien left too high would let the borrower claim the departed slice
 *         out of their own unrelated balance.
 *
 *         Fail closed on a legacy row (owner decision O1 = A, 2026-10-07).
 *         Every chain that runs this code is a fresh deploy, so no snapshot
 *         can predate the row. A snapshot that is active while its total
 *         differs from the row ({LibFallbackCustody.isLegacy}) would be
 *         custody resting in the Diamond under the pre-S2b rule; every
 *         mutating entry refuses it by name (`FallbackCustodyNotVaultHeld`)
 *         rather than paying it out of the Diamond's commingled balance. There
 *         is deliberately no migration code.
 *
 *         VPFI tier. For VPFI collateral the row is an input to the fee-tier
 *         exclusion (a FallbackPending loan keeps the row out of
 *         `loan.borrower`'s tier, as it did when the custody sat in the
 *         Diamond), and the row's mutators notify the exclusion host
 *         themselves. Every vault movement refreshes the owner's tier record
 *         at the write (#1820), so no entry here stamps the tier itself.
 *
 *         The custody mutators ({enterFallback}, {retryFallbackSwap},
 *         {disposeFallbackCustody}) are Diamond-internal (`msg.sender ==
 *         address(this)`, reached through {LibFacet.crossFacetCall}) and are
 *         deliberately NOT `nonReentrant`: every caller (`triggerLiquidation`,
 *         `triggerDefault`, the lender-claim and backstop paths) already holds
 *         the Diamond-wide reentrancy guard, so a guard here would revert every
 *         legitimate call. There is no pause check for the same reason: the
 *         caller's public entry point owns that policy.
 *
 *         The dated end (#3865). Each entry records when the loan entered the
 *         fallback state and the wait in force ({LibFallbackEnd}). Once that
 *         date has passed, {finishFallbackInKind} lets ANYONE finish the loan
 *         in kind, exactly as the lender's claim without a route does up to
 *         the point where it pays the holder: no sale, no internal match, no
 *         price, and nothing paid to the caller or to any wallet. That entry
 *         is public, so unlike the mutators above it takes the Diamond guard
 *         and the pause check itself. It never asks the opening rule
 *         (`LegalFacet.requireMayOpen`): a closing network (#3864) still lets
 *         every open position reach its end.
 *
 *         REFRESH TOGETHER: {FallbackCustodyFacet, RiskFacet, DefaultedFacet,
 *         ClaimFacet, AddCollateralFacet, RepayFacet,
 *         RiskMatchLiquidationFacet}. RiskFacet, DefaultedFacet and ClaimFacet
 *         self-call this facet; refreshing any of them onto this code without
 *         cutting this facet leaves the selectors unrouted, so every
 *         swap-failure liquidation and default, and every FallbackPending
 *         lender claim, reverts `FunctionDoesNotExist`. AddCollateralFacet
 *         (cure), RepayFacet (curing repayment) and RiskMatchLiquidationFacet
 *         (internal match) read and move the same custody row through
 *         {LibFallbackCustody}; one of them left on pre-S2b code would pay
 *         Diamond-held custody that no longer exists, or lien the custody a
 *         second time. The dated finish moves its lender slice through
 *         `SettlementLegFacet.moveFallbackSliceOrPark` (a slice the token
 *         refuses parks there), so a Diamond carrying this facet must route
 *         that selector too, or the finish alone reverts
 *         `FunctionDoesNotExist`.
 */
contract FallbackCustodyFacet is
    IVaipakamErrors,
    DiamondReentrancyGuard,
    DiamondPausable,
    DiamondAccessControl
{
    using SafeERC20 for IERC20;

    // --- Events -----------------------------------------------------------

    /// @notice Emitted when an HF-triggered liquidation ({RiskFacet}) or a
    ///         time-based default ({DefaultedFacet}) falls back to the
    ///         claim-time settlement path because the DEX swap reverted or
    ///         exceeded the slippage ceiling (README §7).
    /// @dev    Re-declared from {RiskFacet} / {DefaultedFacet} with a
    ///         byte-identical signature, so the topic hash is unchanged; those
    ///         facets keep their declarations so their ABIs still decode it.
    ///         Informational: the storage transition is the FallbackPending
    ///         status plus the `s.fallbackSnapshot[loanId]` write; the custody
    ///         itself is evidenced by `FallbackCustodyMoved(Entered)`.
    ///         EventSourcingAudit §1.4 + §1.5 - primary-key-only payload.
    /// @param loanId The loan that entered fallback.
    /// @custom:event-category informational/liquidation
    event LiquidationFallback(uint256 indexed loanId);

    /// @notice Emitted alongside {LiquidationFallback} with the README §7
    ///         three-way split.
    /// @dev    Re-declared with a byte-identical signature (see
    ///         {LiquidationFallback}). The lender / treasury / borrower
    ///         allocation is stored verbatim in `s.fallbackSnapshot[loanId]`.
    /// @param loanId The loan that entered fallback.
    /// @custom:event-category informational/liquidation
    event LiquidationFallbackSplit(uint256 indexed loanId);

    /// @notice Emitted in addition to {LiquidationFallback} and
    ///         {LiquidationFallbackSplit} when the fallback ran without an
    ///         oracle-quorum price: the fair-value split was impossible, so the
    ///         lender's claim takes the whole collateral (treasury and borrower
    ///         zero). Lets indexers tell "lender claim exceeded collateral"
    ///         apart from "oracle quorum stale".
    /// @dev    Re-declared with a byte-identical signature (see
    ///         {LiquidationFallback}). Phase 2 of
    ///         AutonomousLtvAndOracleFallback.md.
    /// @param loanId The loan that entered fallback.
    /// @custom:event-category informational/liquidation
    event LiquidationFallbackOracleUnavailable(uint256 indexed loanId);

    /// @notice #3865 — a loan entered the fallback state and its dated end
    ///         began counting: after `waitSeconds` from `enteredAt`, plus any
    ///         time the platform spends paused (and moved past a sequencer
    ///         outage window it falls in), anyone may finish it in kind.
    ///         {getFallbackEnd} reports the date as it stands.
    /// @param loanId      The loan that entered fallback.
    /// @param enteredAt   The entry time.
    /// @param waitSeconds The wait recorded for this entry.
    /// @custom:event-category informational/liquidation
    event FallbackEndScheduled(uint256 indexed loanId, uint256 enteredAt, uint256 waitSeconds);

    /// @notice #3865 — a loan left in the fallback state past its date was
    ///         finished in kind by `caller`, who received nothing. The
    ///         recorded split was applied as it stood: `lenderPart` reached the
    ///         stored lender's vault (or was parked for the lender side when
    ///         the token refused it, see `SettlementLegFacet.
    ///         SettlementLegParked`), `treasuryPart` reached the treasury, and
    ///         `borrowerPart` stayed in the borrower's vault for the borrower
    ///         position's claim (with any top-up that did not cure). The loan
    ///         is Defaulted; each side collects with its ordinary claim. This
    ///         is NOT a claim by either holder.
    /// @param loanId       The loan finished.
    /// @param lenderPart   Collateral held for the lender side.
    /// @param treasuryPart Collateral that reached the treasury (0 when the
    ///                     token refused it and the slice parked for the
    ///                     treasury; `TreasuryShareParked` then names it).
    /// @param borrowerPart The retained borrower slice of the split.
    /// @param caller       Who ran the step.
    /// @custom:event-category state-change/loan-mutation
    event FallbackFinishedInKind(
        uint256 indexed loanId,
        uint256 lenderPart,
        uint256 treasuryPart,
        uint256 borrowerPart,
        address indexed caller
    );

    /// @notice #3865 — the wait after which a loan left in the fallback state
    ///         may be finished in kind changed. Applies to entries from now
    ///         on; a date already recorded does not move.
    /// @custom:event-category informational/config
    event FallbackEndWaitDaysSet(uint16 waitDays);

    // --- Errors -----------------------------------------------------------

    /// @notice #3865 — {setFallbackEndWaitDays} given a wait outside
    ///         [`LibFallbackEnd.MIN_WAIT_DAYS`, `MAX_WAIT_DAYS`] (0 included).
    error FallbackEndWaitOutOfRange(uint16 waitDays);

    /// @notice #3865 — the loan has no dated end to finish: it is not in the
    ///         fallback state under a live snapshot, or no entry was recorded.
    error FallbackNotFinishable(uint256 loanId);

    /// @notice #3865 — the loan's dated end has not passed yet.
    /// @param endAt The date as it stands now (it moves later while paused).
    error FallbackEndNotReached(uint256 loanId, uint256 endAt);
    /// @notice #3865 — the dated finish found a lender leg already parked on
    ///         the loan, so the lender slice would have no place to park.
    error FallbackLenderLegParked(uint256 loanId);

    /// @notice The fallback split and the custody row disagree.
    /// @dev    The row is the custody; the snapshot is the split of it. Both
    ///         consumers of the split ({disposeFallbackCustody} and the
    ///         internal match) move slices out by the snapshot's figures, so
    ///         the two must agree to the unit or a disposal leaves custody
    ///         stranded under the row or debits past it. Raised by
    ///         {enterFallback} when, after the entry credit, the row is not
    ///         the snapshot total (a split that does not sum to the moved
    ///         collateral, or a row a previous episode left non-zero), and by
    ///         {disposeFallbackCustody} when a non-zero row is not exactly the
    ///         three slices it is about to move.
    /// @param loanId        The loan.
    /// @param snapshotTotal Lender + treasury + borrower collateral recorded.
    /// @param held          The custody row.
    error FallbackSnapshotMismatch(uint256 loanId, uint256 snapshotTotal, uint256 held);

    /// @notice {disposeFallbackCustody} was asked to label the lender slice
    ///         with a move that is not a lender-slice move.
    /// @dev    The lender slice goes vault to vault, labelled `ToLender` (the
    ///         claim) or `ToBackstop` (the backstop absorb). Any other label
    ///         would route the slice through a different transfer (the
    ///         treasury accrual or the retry pull) and misstate it in the
    ///         custody event, so the label is checked rather than trusted.
    /// @param move The rejected label.
    error FallbackLenderMoveInvalid(LibFallbackCustody.Move move);

    // --- Access -----------------------------------------------------------

    /// @notice A Diamond-internal entry was called from outside the Diamond.
    /// @dev    Same name and signature as the `onlyDiamondInternal` error of
    ///         {EncumbranceMutateFacet} and VaultFactoryFacet, so the selector
    ///         is shared and decoders already know it.
    error OnlyDiamondInternal();

    function _checkDiamondInternal() private view {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
    }

    /// @dev The repo's Diamond-internal gate (mirrors EncumbranceMutateFacet):
    ///      only the Diamond itself, through a self-call, may move fallback
    ///      custody. An EOA reaching these selectors could otherwise enter,
    ///      retry or distribute a fallback out of turn.
    modifier onlyDiamondInternal() {
        _checkDiamondInternal();
        _;
    }

    // --- Entry ------------------------------------------------------------

    /// @notice Enter FallbackPending for a loan whose liquidation or default
    ///         swap failed: record the README §7 three-way split and both
    ///         claim rows in collateral units, return the collateral to
    ///         `loan.borrower`'s vault under the lien and credit the custody
    ///         row, transition Active -> FallbackPending, mark both position
    ///         NFTs, emit the entry events.
    /// @dev    The single fallback producer (it replaced the two identical
    ///         `_fullCollateralTransferFallback` copies in RiskFacet and
    ///         DefaultedFacet). Caller preconditions, unchanged from S2a: the
    ///         collateral lien has been released, `loan.collateralAmount` has
    ///         been withdrawn into the Diamond, and every swap adapter
    ///         reverted (approvals reset). After this returns the Diamond
    ///         keeps NOTHING of it.
    ///         The order is load-bearing:
    ///         1. {_custodyIntoVault} (`Entered`), shared with the retry
    ///            restore so custody always goes back into the vault one way:
    ///            `depositLocked` into `loan.borrower`'s vault (the vault
    ///            resolves behind the receive-side pin, so a borrower flagged
    ///            after init cannot brick the forced close-out; the
    ///            protocol-tracked balance ticks; NO tier rollup), the row
    ///            credit and the lien re-created (create-if-absent on the row
    ///            the caller released), both for what the vault RECEIVED.
    ///            #2440 — the loan's collateral then becomes that figure: a
    ///            token that delivers less than it sends shrinks this loan's
    ///            custody, never another owner's balance.
    ///         2. Write the snapshot and the claim rows (the split sums to
    ///            `loan.collateralAmount`, {LibFallback.computeFallbackEntitlements}),
    ///            computed on the custody actually held, so the waterfall
    ///            gives the lender their due first out of what exists.
    ///            Then the check that the row equals the snapshot total, so
    ///            the row and the split agree from birth.
    ///         3. The Active -> FallbackPending transition. Its exclusion sync
    ///            installs the FallbackPending clause (VPFI collateral), which
    ///            refreshes the borrower's tier record at the deposited balance
    ///            minus the row (#1820). Step 2 changes no exclusion: the loan
    ///            is still Active and carries no exclusion record, so its
    ///            notifies are no-ops.
    ///         4. NFT statuses, then the three entry events. DefaultedFacet
    ///            still emits its own `LoanFallbackPending` after this returns.
    ///         Reads no caller context: the body depends only on `loanId`,
    ///         storage, `address(this)` and `block.timestamp`.
    /// @param loanId The loan entering fallback.
    function enterFallback(uint256 loanId) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // #1566 S2b - the custody goes back to the borrower's vault in this
        // transaction, under the lien, and the row records it (step 1).
        // #2440 - the loan's collateral is what the vault received.
        LibLoanCollateral.set(loan, _custodyIntoVault(
            s,
            loanId,
            loan.borrower,
            loan.collateralAsset,
            loan.collateralAmount,
            LibFallbackCustody.Move.Entered
        ));

        (
            uint256 lenderCol,
            uint256 treasuryCol,
            uint256 borrowerCol,
            uint256 lenderPrincDue,
            uint256 treasuryPrincDue,
            bool oracleAvailable
        ) = LibFallback.computeFallbackEntitlements(address(this), loan, loanId);

        s.fallbackSnapshot[loanId] = LibVaipakam.FallbackSnapshot({
            lenderCollateral: lenderCol,
            treasuryCollateral: treasuryCol,
            borrowerCollateral: borrowerCol,
            lenderPrincipalDue: lenderPrincDue,
            treasuryPrincipalDue: treasuryPrincDue,
            active: true,
            retryAttempted: false,
            rateNum: 0,
            rateDen: 0,
            lenderBonusDue: LibFallback.lenderBonus(loan)
        });
        // #3760 — an open advance on the position takes its in-kind share
        // after the one retry at the rate this split used: record it.
        if (s.advances[loanId].open && oracleAvailable) {
            (, LibFallback.Rate memory r) =
                LibFallback.tryOracleRate(address(this), loan.collateralAsset, loan.principalAsset);
            s.fallbackSnapshot[loanId].rateNum = r.num;
            s.fallbackSnapshot[loanId].rateDen = r.den;
        }

        // Record claims in collateral units. ClaimFacet will either rewrite
        // these to principal-asset amounts on a successful retry, or move
        // the collateral out of the borrower's vault per this split if the
        // retry fails (or none is run).
        LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
            asset: loan.collateralAsset,
            amount: lenderCol,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: loan.collateralAsset,
            amount: borrowerCol,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: borrowerCol == 0
        });
        _requireSnapshotMatchesRow(loanId);

        // #3865 - the dated end starts counting at this entry, with the wait
        // in force now. A previous episode's record is overwritten.
        uint256 waitSeconds = LibFallbackEnd.record(s, loanId);

        // #998 S10 (#1006 / #1132) - capture a confirmed freeze at fallback ENTRY,
        // where the oracle is up (both producers are HF- or grace-gated). Unlike an atomic
        // liquidation, the lender + borrower shares here are distributed LATER inside
        // a claim that can itself run during an oracle outage (fallback distribution
        // needs no oracle), so entry is the only reliable moment to record an
        // affirmative flag for BOTH the lender claim and the deferred borrower claim.
        // The `EncumbranceMutateFacet.terminalize` host records both holders AT this
        // Active->FallbackPending entry transition (design §2 Invariant A -
        // fallback-entry is a register-triggering edge).

        // Enter fallback-pending state. Borrower may still cure via addCollateral
        // or repayLoan until the lender claims; see LibVaipakam.LoanStatus docs.
        // #1132 (S10 central enforcement) - route through the
        // `EncumbranceMutateFacet.terminalize` host so the validated Active->FallbackPending
        // transition AND both holders' fail-closed frozen-claimant markers land
        // in one place. Its tier-exclusion sync is step 3 above.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalize.selector,
                loanId,
                LibVaipakam.LoanStatus.Active,
                LibVaipakam.LoanStatus.FallbackPending
            ),
            bytes4(0)
        );

        // Mark NFTs with pending status - final Defaulted/Liquidated label is
        // written once the lender claims (or the borrower cures back to Active).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.lenderTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanFallbackPending
            ),
            NFTStatusUpdateFailed.selector
        );

        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                loan.borrowerTokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanFallbackPending
            ),
            NFTStatusUpdateFailed.selector
        );

        // §1.4 + §1.5 - informational events carry only the loanId primary
        // key. lender + split are recoverable from s.loans[loanId] and
        // s.fallbackSnapshot[loanId] respectively. The
        // {LiquidationFallbackOracleUnavailable} extra event (Phase 2
        // of AutonomousLtvAndOracleFallback.md) fires when the
        // fair-value split was impossible due to stale oracle quorum
        // - the lender absorbed everything in that case.
        emit LiquidationFallback(loanId);
        emit LiquidationFallbackSplit(loanId);
        if (!oracleAvailable) emit LiquidationFallbackOracleUnavailable(loanId);
        emit FallbackEndScheduled(loanId, block.timestamp, waitSeconds);
    }

    // --- Claim-time retry -------------------------------------------------

    /// @notice Claim-time retry of the failed liquidation swap: pulls the
    ///         fallback custody out of `loan.borrower`'s vault and sells it
    ///         for the principal asset under the same slippage floor the
    ///         liquidation used. Proceeds land in the Diamond, where the
    ///         caller distributes them in the same transaction.
    /// @dev    Sells ONLY the custody row, never a FallbackPending top-up: the
    ///         top-up shares the vault and the lien but is owed to the
    ///         borrower, and the snapshot's principal-due figures the caller
    ///         distributes against describe only the fallback episode. The
    ///         expected output and the floor are computed on what reached the
    ///         Diamond.
    ///         Fail closed on a legacy row (`FallbackCustodyNotVaultHeld`);
    ///         a zero row (a snapshot a partial internal match scaled to
    ///         nothing) returns `(false, 0)` without a pull.
    ///         The pull is a {_moveOut} (`RetryPulled`) that returns what
    ///         reached the Diamond. #2440 — the retry acts on that figure, as
    ///         every forced close-out does: the expected output, the floor and
    ///         the sale use it, so a token that delivers less than it sends is
    ///         never made up from the Diamond's other balance. On failure the
    ///         custody is RESTORED before returning ({_custodyIntoVault}): the
    ///         tokens go back into the vault through the pinned deposit (a
    ///         borrower flagged after entry must not brick the lender's
    ///         recovery), the row is re-credited (`RetryRestored`; its notify
    ///         re-derives the exclusion against the restored balance, so no
    ///         dip), and the lien is raised back by what the vault received.
    ///         When that is less than the row the pull debited, the snapshot
    ///         gives up the difference lender last ({_absorbCustodyShortfall}).
    ///         The restore is required, not cosmetic: the backstop path may
    ///         return without disposing after a failed retry (zero lender
    ///         slice), and the custody must then be exactly where it was.
    ///         Observability caveat (RL-2): the pull emits `VaultVpfiDebited`
    ///         for VPFI and the restore has no credit counterpart there, so a
    ///         failed VPFI retry understates the borrower's reward-retention
    ///         figure by the row; no funds are affected.
    ///         The callers (the ClaimFacet lender claim and keeper backstop)
    ///         keep `snap.retryAttempted`, `ClaimRetryExecuted` and the
    ///         proceeds distribution. `retryCalls` is `memory` (ABI-decoded
    ///         here) for the failover loop; the selector is the same as for a
    ///         calldata parameter.
    /// @param loanId     The FallbackPending loan.
    /// @param retryCalls Caller-ranked adapter try-list.
    /// @return ok        True iff an adapter committed.
    /// @return proceeds  Principal-asset proceeds on success, 0 otherwise.
    function retryFallbackSwap(
        uint256 loanId,
        LibSwap.AdapterCall[] memory retryCalls
    ) external onlyDiamondInternal returns (bool ok, uint256 proceeds) {
        LibFallbackCustody.requireVaultHeld(loanId);
        uint256 held = LibFallbackCustody.held(loanId);
        if (held == 0) return (false, 0);

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address borrower = loan.borrower;
        address c = loan.collateralAsset;

        uint256 pulled =
            _moveOut(s, loanId, borrower, c, held, LibFallbackCustody.Move.RetryPulled, address(this));

        uint256 minOut = (LibFallback.expectedSwapOutput(
            address(this),
            c,
            loan.principalAsset,
            pulled
        ) * (LibVaipakam.BASIS_POINTS - LibVaipakam.cfgMaxLiquidationSlippageBps())) /
            LibVaipakam.BASIS_POINTS;

        // Soft-fail failover, NOT LibSwap.swapWithFailover: see
        // {_swapWithFailoverMem} for the two differences and why they hold.
        (ok, proceeds) = _swapWithFailoverMem(
            loanId,
            c,
            loan.principalAsset,
            pulled,
            minOut,
            address(this),
            retryCalls
        );
        if (!ok) {
            // Every adapter reverted, so its transfer rolled back and the
            // Diamond still holds exactly `pulled` of the pulled custody.
            uint256 restored =
                _custodyIntoVault(s, loanId, borrower, c, pulled, LibFallbackCustody.Move.RetryRestored);
            if (restored < held) _absorbCustodyShortfall(s, loanId, held - restored);
            _requireSnapshotMatchesRow(loanId);
        }
    }

    // --- In-kind distribution ---------------------------------------------

    /// @notice Moves the recorded fallback split out of `loan.borrower`'s
    ///         vault: the treasury slice to the treasury, the lender slice
    ///         vault to vault into `lenderSliceOwner`'s vault, and the
    ///         borrower residual stays in place, still under the lien.
    /// @dev    Used when the claim-time retry failed or was not run, by the
    ///         lender claim (`lenderSliceOwner = loan.lender`, `ToLender`) and
    ///         by the backstop absorb (`lenderSliceOwner = backstop vault`,
    ///         `ToBackstop`). Each departing slice is a {_moveOut}: row debit,
    ///         lien decrement by the slice, then the move under the from-side
    ///         exemption (a borrower flagged after entry must not strand the
    ///         lender's or the treasury's slice). The borrower residual is a
    ///         row debit ONLY (`RetainedForBorrower`): the tokens are already
    ///         where they belong and the lien over them stays as the residual
    ///         claim's lien, so no re-lien is needed and none is done. After
    ///         this the row is 0 and the lien is the residual plus any
    ///         FallbackPending top-up, which is exactly what the Defaulted
    ///         fold records as the borrower's owed collateral.
    ///         Reads the live snapshot and NEVER mutates it; the caller clears
    ///         `snap.active` afterwards. The return values are what actually
    ///         moved, so a caller (the backstop warehouse counter) never
    ///         re-reads a snapshot field for them.
    ///         Fail closed on a legacy row. A zero row returns `(0, 0, 0)`
    ///         with nothing moved: a snapshot a partial internal match scaled
    ///         to nothing, whose proceeds already sit in `heldForLender`. The
    ///         row also bounds a repeat: a second call finds it at 0.
    /// @param loanId           The FallbackPending loan whose snapshot is distributed.
    /// @param lenderSliceOwner Vault owner that receives the lender slice.
    /// @param lenderMove       `ToLender` or `ToBackstop`, the label of that move.
    /// @return toTreasury          Collateral that reached the treasury now (0 when the
    ///                             token refused it and the slice parked in the
    ///                             borrower's vault for the treasury).
    /// @return toLenderSlice       Collateral moved into `lenderSliceOwner`'s vault.
    /// @return retainedForBorrower Collateral left in the borrower's vault under the lien.
    function disposeFallbackCustody(
        uint256 loanId,
        address lenderSliceOwner,
        LibFallbackCustody.Move lenderMove
    )
        external
        onlyDiamondInternal
        returns (uint256 toTreasury, uint256 toLenderSlice, uint256 retainedForBorrower)
    {
        if (
            lenderMove != LibFallbackCustody.Move.ToLender &&
            lenderMove != LibFallbackCustody.Move.ToBackstop
        ) revert FallbackLenderMoveInvalid(lenderMove);
        (toTreasury, toLenderSlice, retainedForBorrower) =
            _dispose(loanId, lenderSliceOwner, lenderMove, false);
    }

    /// @dev The in-kind split, written once for {disposeFallbackCustody} and
    ///      {finishFallbackInKind}. `parkLender` selects how the lender slice
    ///      leaves: false = the claim's and the absorb's {_moveOut}
    ///      vault-to-vault deposit (a refusing token reverts, and the claim
    ///      can be retried); true = the dated finish, which no one may be
    ///      held up on, so a slice the token refuses parks in the borrower's
    ///      vault for the lender side ({_lenderSliceOrPark}). The treasury
    ///      slice parks on BOTH routes when the token refuses the treasury
    ///      ({_treasurySliceOrPark}, the #3669 rule every other forced
    ///      close-out uses), so neither the claim nor the finish is held up by
    ///      a fault on the treasury's side. Everything else (the legacy
    ///      refusal, the row check, the retained borrower slice) is the same
    ///      code on both routes. `toTreasury` is what reached the treasury
    ///      now: 0 when the slice parked (`TreasuryShareParked` names it).
    function _dispose(
        uint256 loanId,
        address lenderSliceOwner,
        LibFallbackCustody.Move lenderMove,
        bool parkLender
    ) private returns (uint256 toTreasury, uint256 toLenderSlice, uint256 retainedForBorrower) {
        LibFallbackCustody.requireVaultHeld(loanId);
        uint256 held = LibFallbackCustody.held(loanId);
        if (held == 0) return (0, 0, 0);

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loanId];
        address borrower = loan.borrower;
        address c = loan.collateralAsset;
        toTreasury = snap.treasuryCollateral;
        toLenderSlice = snap.lenderCollateral;
        retainedForBorrower = snap.borrowerCollateral;
        // The three slices must drain the row exactly: fewer would strand
        // custody under a row no one disposes, more would debit past it.
        if (toTreasury + toLenderSlice + retainedForBorrower != held) {
            revert FallbackSnapshotMismatch(
                loanId, toTreasury + toLenderSlice + retainedForBorrower, held
            );
        }

        // #2440 — each return is what actually arrived, so the treasury
        // accrual and the lender slice the caller books never name tokens
        // that a fee-charging collateral kept back.
        toTreasury = _treasurySliceOrPark(s, loanId, borrower, c, toTreasury);
        toLenderSlice = parkLender
            ? _lenderSliceOrPark(loanId, toLenderSlice)
            : _moveOut(s, loanId, borrower, c, toLenderSlice, lenderMove, lenderSliceOwner);
        if (retainedForBorrower > 0) {
            LibFallbackCustody.debit(
                loanId, retainedForBorrower, LibFallbackCustody.Move.RetainedForBorrower, borrower
            );
        }
    }

    // --- The dated end (#3865) -------------------------------------------

    /// @notice Finishes in kind a loan left in the fallback state past its
    ///         date. Anyone may call it; it pays its caller nothing and pays
    ///         no wallet.
    /// @dev    Does exactly what the lender's claim without a route does
    ///         (`ClaimFacet._claimAsLenderImpl` with an empty try-list), up to
    ///         the point where that claim pays the holder, in this order:
    ///         1. Registers both holders under the sanctions hold
    ///            (`EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth`,
    ///            the claim's `_stampFrozenClaimants`). A flagged holder does
    ///            NOT block the step: the other side must not be held up, and
    ///            a flagged lender's part is deposited into its own vault and
    ///            stays locked until its claim passes the fail-closed screen.
    ///         2. Applies the recorded split AS IT STANDS (the entry's split,
    ///            scaled by any part internal match since; never worked out
    ///            again from a price) through {_dispose}: the treasury slice
    ///            to the treasury, the lender slice into the stored lender's
    ///            vault (parked for the lender side when the token refuses it,
    ///            `SettlementLegFacet.moveFallbackSliceOrPark`), the borrower
    ///            slice left in place under the lien. A legacy Diamond-held
    ///            row is refused (`FallbackCustodyNotVaultHeld`). The lender
    ///            claim row names the slice, as the claim's disposal leaves it
    ///            (its asset and kind were written at entry).
    ///         3. Clears the snapshot and the lender's backstop request (it
    ///            lapses, as on a cure).
    ///         4. FallbackPending -> Defaulted through
    ///            `EncumbranceMutateFacet.terminalizeFromAny`, then the reward
    ///            close (`InteractionRewardsFacet.liquidationRewardClose`), as
    ///            the claim's forced terminal does.
    ///         5. Folds the loan's remaining collateral lien (the borrower
    ///            slice plus any top-up that did not cure) into the borrower
    ///            claim, with the claim's Defaulted-gated rule.
    ///         6. Marks both position tokens Loan Defaulted. The claim burns
    ///            the lender's token because it pays the holder; here no one
    ///            is paid, so both tokens stay live for their claims, which
    ///            mark them Loan Closed and burn them as usual.
    ///         What a part match already holds for the lender
    ///         (`heldForLender`) is not touched: the lender's claim pays it.
    ///         No sale, no internal match (so no matcher's share for finishing
    ///         someone else's loan), no price. The caller is not screened:
    ///         the step pays it nothing (a Tier-2 close-out). It never asks
    ///         the opening rule, so it runs on a closing network.
    /// @param loanId The FallbackPending loan whose date has passed.
    function finishFallbackInKind(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        (,, uint256 endAt) = LibFallbackEnd.dateOf(s, loanId);
        if (endAt == 0) revert FallbackNotFinishable(loanId);
        if (block.timestamp < endAt) revert FallbackEndNotReached(loanId, endAt);
        // A loan has at most one parked lender leg, and the lender slice may
        // need that place. No path parks a leg on a loan still in fallback
        // today; this refuses by name rather than relying on it.
        if (s.parkedLenderLeg[loanId].payer != address(0)) revert FallbackLenderLegParked(loanId);

        // 1. Both holders under the sanctions hold, as a claim registers them.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth.selector, loanId),
            bytes4(0)
        );

        // 2. The recorded split as it stands, the lender slice parkable.
        (uint256 toTreasury, uint256 toLender, uint256 retained) =
            _dispose(loanId, loan.lender, LibFallbackCustody.Move.ToLender, true);
        // #3760 — booked as the claim's in-kind settlement does: an open
        // advance takes its part of the slice at the fallback's own rate (a
        // parked slice is split when it is released), the row keeps the rest.
        LibLenderSide.settleFinalInKind(s, loanId, toLender);

        // 3. The episode is over; the lender's backstop request lapses.
        s.fallbackSnapshot[loanId].active = false;
        delete s.lenderBackstopOptIn[loanId];

        // 4. Terminal, then the reward close the claim's forced terminal runs.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                EncumbranceMutateFacet.terminalizeFromAny.selector,
                loanId,
                LibVaipakam.LoanStatus.Defaulted
            ),
            bytes4(0)
        );
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(InteractionRewardsFacet.liquidationRewardClose.selector, loanId),
            RewardHookCallFailed.selector
        );

        // 5. The claim's Defaulted fold: the collateral still under the loan's
        //    lien is what the borrower position is owed.
        {
            LibVaipakam.ClaimInfo storage bClaim = s.borrowerClaims[loanId];
            LibVaipakam.Encumbrance storage lienRow = s.loanCollateralLien[loanId];
            uint256 owedCollateral = lienRow.released ? 0 : lienRow.amount;
            if (owedCollateral > 0 && (bClaim.amount == 0 || bClaim.asset == loan.collateralAsset)) {
                bClaim.asset = loan.collateralAsset;
                bClaim.amount = owedCollateral;
                bClaim.assetType = LibVaipakam.AssetType.ERC20;
                bClaim.tokenId = 0;
                bClaim.quantity = 0;
                bClaim.claimed = false;
            }
        }

        // 6. Both tokens read Loan Defaulted until their claims close them.
        _markDefaulted(loan.lenderTokenId, loanId);
        _markDefaulted(loan.borrowerTokenId, loanId);

        emit FallbackFinishedInKind(loanId, toLender, toTreasury, retained, msg.sender);
    }

    /// @dev Distributes principal-asset proceeds from a successful retry
    ///      swap. Lender first (up to the snapshot's `lenderPrincipalDue`),
    ///      then treasury (`treasuryPrincipalDue`), then borrower surplus.
    ///      How those figures are computed is defined in ONE place,
    ///      `LibFallback.computeFallbackEntitlements` — read it there; it
    ///      includes no late fee (#2428). A partial internal match after
    ///      fallback entry scales the snapshot, so the figures are the
    ///      snapshot's current values. Rewrites the lender and borrower claim records to the
    ///      principal asset so the normal withdrawal flow below works.
    /// @dev   `address(this)`-gated: ClaimFacet self-calls it after a retry
    ///        swap ({retryFallbackSwap}) committed, on the claim and the
    ///        backstop paths alike. Moved here from ClaimFacet (#3760, EIP-170
    ///        room), beside the retry it follows; no state of its own.
    function distributeRetryProceeds(uint256 loanId, uint256 proceeds) external onlyDiamondInternal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loanId];

        uint256 lenderGets;
        uint256 treasuryGets;
        uint256 borrowerGets;
        if (proceeds <= snap.lenderPrincipalDue) {
            lenderGets = proceeds;
        } else {
            lenderGets = snap.lenderPrincipalDue;
            uint256 rem = proceeds - lenderGets;
            treasuryGets = snap.treasuryPrincipalDue <= rem
                ? snap.treasuryPrincipalDue
                : rem;
            borrowerGets = rem - treasuryGets;
        }

        // #2440 — measured, accrued as it arrived (TreasuryFeeFacet).
        // #3669 — a refused share waits, liened, in the borrower's vault.
        LibFacet.treasuryShareOrPark(2, loan.borrower, loan.principalAsset, treasuryGets);

        if (lenderGets > 0) {
            // #821 (Codex #832 r4 P1) — vault-lock so a flagged stored lender
            // doesn't brick the retry distribution (T-051 — the Diamond-side
            // transfer ticks protocolTrackedVaultBalance so the eventual
            // claimAsLender's vaultWithdrawERC20 doesn't underflow).
            // #2440 — the claim below names what the vault received.
            // #3268 — through the settlement seam: the lender's due is a
            // repayment leg carrying its principal part. A token that refuses
            // the lender side's vault leaves the share, liened, in the
            // borrower's vault (where the retry's proceeds were sold from), and
            // the lender's claim moves it before paying out.
            (lenderGets,) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        SettlementLegFacet.depositLenderShareOrPark,
                        (
                            LibVaipakam.LegTerms(
                                loanId,
                                loan.lenderTokenId,
                                LibVaipakam.LegPurpose.Repayment,
                                loan.principalAsset,
                                lenderGets,
                                lenderGets < loan.principal ? lenderGets : loan.principal
                            ),
                            loan.borrower
                        )
                    ),
                    IVaipakamErrors.VaultDepositFailed.selector
                ),
                (uint256, bool)
            );
            // #998 S10 (#1006) — no per-site marker: the fail-closed freeze of a
            // registered-flagged CLAIMANT is now stamped + checked centrally at the
            // `claimAsLender` / `claimAsBorrower` gate (Codex #1122-rework r3), which
            // covers every claim-creation path (this retry distribution included)
            // without a per-site stamp.
        }
        if (borrowerGets > 0) {
            // #821 (Codex #832 r4 P1) — vault-lock the borrower residual so a
            // flagged stored borrower doesn't brick the retry distribution.
            // #2440 — the claim below names what the vault received.
            borrowerGets = LibSanctionedLock.depositLocked(
                s, loan.borrower, loanId, loan.principalAsset, borrowerGets
            );
            // #661 (Codex #674 P1) — the FallbackPending retry is a FOURTH
            // borrower-VPFI-surplus terminal: reserve it against the unstake
            // path, like the default / liquidation surplus sites. Released in
            // `claimAsBorrower` (which runs `releaseBorrowerProceeds`). No-op for
            // non-VPFI. (The lender retry-proceeds reserve is the separate
            // pre-existing #592 gap noted on `lenderProceedsEncumbered`.)
            if (loan.principalAsset == s.vpfiToken) {
                LibEncumbrance.encumberBorrowerProceeds(
                    loanId, loan.borrower, loan.principalAsset, borrowerGets
                );
            }
        }

        LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
            asset: loan.principalAsset,
            amount: lenderGets,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: loan.principalAsset,
            amount: borrowerGets,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: borrowerGets == 0
        });
    }

    /// @notice A loan's dated end, as it stands now.
    /// @dev    All zero (and not finishable) when the loan is not in the
    ///         fallback state under a live snapshot, or no entry was recorded
    ///         for it: a record a cured episode left behind is never reported.
    ///         `endAt` is computed on the loan clock now, so it moves later
    ///         while the platform is paused and past a sequencer outage window
    ///         it falls in; it is what {finishFallbackInKind} compares with.
    /// @param loanId The loan to read.
    /// @return enteredAt   When the current fallback episode began (0 = none).
    /// @return waitSeconds The wait recorded at that entry (0 = none).
    /// @return endAt       The date after which the loan may be finished (0 = none).
    /// @return finishable  True iff {finishFallbackInKind} would pass its
    ///                     date, pause, custody and parked-leg checks now.
    ///                     A slice the token refuses does not stop the step
    ///                     (each parks, for the lender side or the
    ///                     treasury); it does not foresee any other revert
    ///                     inside a hook it calls.
    function getFallbackEnd(uint256 loanId)
        external
        view
        returns (uint256 enteredAt, uint256 waitSeconds, uint256 endAt, bool finishable)
    {
        (enteredAt, waitSeconds, endAt) = LibFallbackEnd.dateOf(LibVaipakam.storageSlot(), loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        finishable = endAt != 0 && block.timestamp >= endAt && !LibPausable.paused()
            && !LibFallbackCustody.isLegacy(loanId) && s.parkedLenderLeg[loanId].payer == address(0);
    }

    /// @notice Sets the wait, in days, after which a loan left in the fallback
    ///         state may be finished in kind. Applies to entries from now on;
    ///         a date already recorded never moves.
    /// @dev    ADMIN_ROLE, which the handover gives to the governance
    ///         timelock, so a change waits out the governance delay, like the
    ///         other bounded loan settings. Bounded [14, 90]; 0 is refused,
    ///         and a Diamond that never set it reads the default (30).
    function setFallbackEndWaitDays(uint16 waitDays)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (waitDays < LibFallbackEnd.MIN_WAIT_DAYS || waitDays > LibFallbackEnd.MAX_WAIT_DAYS) {
            revert FallbackEndWaitOutOfRange(waitDays);
        }
        LibVaipakam.storageSlot().fallbackEndWaitDays = waitDays;
        emit FallbackEndWaitDaysSet(waitDays);
    }

    /// @notice The wait in force for a new fallback entry, in days: the
    ///         governed value, or 30 while none is set.
    function getFallbackEndWaitDays() external view returns (uint256) {
        return LibFallbackEnd.waitDays(LibVaipakam.storageSlot());
    }

    // --- Read -------------------------------------------------------------

    /// @notice Where a loan's liquidation-fallback custody rests.
    /// @dev    The one read the custody census and the Diamond-custody
    ///         attribution invariant (#2141) consume, so neither re-derives
    ///         the rule. `vaultHeld` is the custody row: the fallback custody
    ///         held in `loan.borrower`'s vault under the lien (non-zero only
    ///         while FallbackPending; a top-up is not part of it).
    ///         `legacyDiamondHeld` is non-zero only for a legacy row
    ///         ({LibFallbackCustody.isLegacy}: active snapshot whose total
    ///         differs from the row), where it is the snapshot total resting in
    ///         the Diamond under the pre-S2b rule. On a fresh deploy (owner
    ///         decision O1 = A) it is always 0, and a non-zero value means a
    ///         consumer will refuse the loan with `FallbackCustodyNotVaultHeld`.
    ///         A resolved snapshot keeps its fields (they are not zeroed) but
    ///         holds nothing, so it reads (0, 0).
    /// @param loanId The loan to read.
    /// @return vaultHeld         Fallback custody held in the borrower's vault.
    /// @return legacyDiamondHeld Fallback custody resting in the Diamond's own balance (legacy rows only).
    function getFallbackCustody(uint256 loanId)
        external
        view
        returns (uint256 vaultHeld, uint256 legacyDiamondHeld)
    {
        vaultHeld = LibFallbackCustody.held(loanId);
        if (LibFallbackCustody.isLegacy(loanId)) {
            legacyDiamondHeld = LibFallbackCustody.snapshotTotal(loanId);
        }
    }

    // --- Custody moves (private) ------------------------------------------

    /// @dev Custody that sits in the Diamond (just withdrawn by the producer,
    ///      or pulled for a retry that failed) goes into `borrower`'s vault
    ///      under the lien, and the row is credited for it. Used by the entry
    ///      (`Entered`) and by the retry restore (`RetryRestored`), so both
    ///      put custody back the same way:
    ///      1. `depositLocked`: the vault resolves behind the receive-side pin
    ///         (a borrower flagged after init must not brick a forced
    ///         close-out or the lender's recovery), the protocol-tracked
    ///         balance ticks, and there is no tier rollup.
    ///      2. The row credit; its notify re-derives the exclusion against a
    ///         balance that already includes the deposit, so no dip.
    ///      3. The lien rises by the same amount (create-if-absent).
    ///      #2440 — steps 2 and 3 use what the vault RECEIVED (returned), not
    ///      `amount`: a token that delivers less than it sends leaves the row
    ///      and the lien equal to the tokens actually there.
    ///      The caller then requires the row to equal the snapshot total
    ///      ({_requireSnapshotMatchesRow}): at entry that pins the split to
    ///      the collateral actually placed under the row (and a row a
    ///      previous episode left non-zero); on a restore the row returns to
    ///      the total the pull took it from, less any delivery shortfall the
    ///      snapshot has absorbed.
    ///      At entry the loan is still Active and carries no exclusion
    ///      record, so steps 2 and 3 notify nothing whichever comes first and
    ///      the transition's sync installs the exclusion; on a restore the
    ///      credit's notify re-installs it and the lien increment changes no
    ///      exclusion. One order therefore serves both.
    function _custodyIntoVault(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address borrower,
        address asset,
        uint256 amount,
        LibFallbackCustody.Move move
    ) private returns (uint256 credited) {
        credited = LibSanctionedLock.depositLocked(s, borrower, loanId, asset, amount);
        LibFallbackCustody.credit(loanId, credited, move, borrower);
        LibEncumbrance.incrementCollateralLien(loanId, credited);
    }

    /// @dev The row must equal the snapshot total: the custody discriminator
    ///      ({LibFallbackCustody.isLegacy}) stays false and no unit of the row
    ///      is attributed to no slice.
    function _requireSnapshotMatchesRow(uint256 loanId) private view {
        uint256 total = LibFallbackCustody.snapshotTotal(loanId);
        uint256 row = LibFallbackCustody.held(loanId);
        if (total != row) revert FallbackSnapshotMismatch(loanId, total, row);
    }

    /// @dev #2440 — a failed retry restored less than the row its pull
    ///      debited (a collateral that delivers less than it sends lost some
    ///      on the way out and back). The snapshot gives up exactly that
    ///      difference, lender LAST (owner decision 2026-10-20: on a
    ///      liquidation the lender is made whole first): the borrower's slice
    ///      first, then the treasury's, then the lender's. The principal-due
    ///      figures are untouched — the debt did not change, only the
    ///      collateral that secures it. The two claim rows follow their
    ///      slices, as every snapshot rescale keeps them, and so does the
    ///      loan's collateral: `collateralAmount` is the row plus any
    ///      FallbackPending top-up (the figure the internal match and the
    ///      cure read), so it falls by the same difference the row did.
    function _absorbCustodyShortfall(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        uint256 shortfall
    ) private {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibLoanCollateral.reduce(loan, shortfall < loan.collateralAmount ? shortfall : loan.collateralAmount);
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loanId];
        uint256 take = shortfall < snap.borrowerCollateral ? shortfall : snap.borrowerCollateral;
        snap.borrowerCollateral -= take;
        shortfall -= take;
        take = shortfall < snap.treasuryCollateral ? shortfall : snap.treasuryCollateral;
        snap.treasuryCollateral -= take;
        snap.lenderCollateral -= shortfall - take;
        LibLenderSide.setFinalAmount(s, loanId, snap.lenderCollateral);
        LibVaipakam.ClaimInfo storage borrowerClaim = s.borrowerClaims[loanId];
        borrowerClaim.amount = snap.borrowerCollateral;
        borrowerClaim.claimed = snap.borrowerCollateral == 0;
    }

    /// @dev The one move-out sequence for every slice that leaves the
    ///      borrower's vault (see the contract header for why the order is
    ///      fixed): row debit, lien decrement by the same amount, then the
    ///      transfer. The transfer depends on the move:
    ///      - `RetryPulled`: vault -> the Diamond under the from-side
    ///        exemption.
    ///      - `ToLender` / `ToBackstop`: vault -> `to`'s vault through the
    ///        pinned vault-to-vault deposit, which ticks `to`'s tracked balance.
    ///      #2440 — returns what arrived at `to`, never more than `amount`
    ///      (the row and the lien fall by `amount`: that is what left the
    ///      vault). The treasury accrual and `to`'s tracked balance record
    ///      the arrival, and a caller books only the returned figure.
    ///      A zero amount moves nothing and emits nothing.
    function _moveOut(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address borrower,
        address asset,
        uint256 amount,
        LibFallbackCustody.Move move,
        address to
    ) private returns (uint256 arrived) {
        if (amount == 0) return 0;
        LibFallbackCustody.debit(loanId, amount, move, to);
        LibEncumbrance.decrementCollateralLien(loanId, amount);
        if (move == LibFallbackCustody.Move.RetryPulled) {
            arrived = LibSanctionedLock.pullToDiamond(s, borrower, asset, amount, loanId, OutflowReason.SWAP);
        } else {
            arrived = LibSanctionedLock.depositLockedFromVault(borrower, to, loanId, asset, amount, OutflowReason.DEFAULT_TRANSFER);
        }
    }

    /// @dev #3865 — the dated finish's lender slice. The same first two
    ///      steps as {_moveOut} (row debit labelled `ToLender`, lien decrement
    ///      by the slice), then the move through the refused-leg host, which
    ///      deposits the slice into the stored lender's vault or parks it in
    ///      the borrower's vault for the lender side. Returns the figure the
    ///      lender claim names: what arrived, or the parked slice (its release
    ///      at the claim rewrites the claim to what then arrives).
    function _lenderSliceOrPark(uint256 loanId, uint256 amount)
        private
        returns (uint256 forLender)
    {
        if (amount == 0) return 0;
        LibFallbackCustody.debit(
            loanId, amount, LibFallbackCustody.Move.ToLender, LibVaipakam.storageSlot().loans[loanId].lender
        );
        LibEncumbrance.decrementCollateralLien(loanId, amount);
        (forLender,) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.moveFallbackSliceOrPark, (loanId, amount)),
                bytes4(0)
            ),
            (uint256, bool)
        );
    }

    /// @dev #3865 — the in-kind split's treasury slice, on the claim and the
    ///      dated finish alike. The same first two
    ///      steps as {_moveOut} (row debit labelled `ToTreasury`, lien
    ///      decrement by the slice), then the #3669 forced close-out rule
    ///      (`LibFacet.treasuryShareOrPark`, from the borrower's vault, under
    ///      the move-out exemption): moved to the treasury and accrued as it
    ///      arrived, or, when the token refuses the treasury, left in the
    ///      borrower's vault under a lien for the treasury. Returns what
    ///      reached the treasury now (0 when parked).
    function _treasurySliceOrPark(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        address borrower,
        address asset,
        uint256 amount
    ) private returns (uint256 accrued) {
        if (amount == 0) return 0;
        LibFallbackCustody.debit(loanId, amount, LibFallbackCustody.Move.ToTreasury, LibTreasury.ofUserVault(borrower));
        LibEncumbrance.decrementCollateralLien(loanId, amount);
        LibSanctionedLock.beginMoveOut(s, borrower);
        accrued = LibFacet.treasuryShareOrPark(1, borrower, asset, amount);
        LibSanctionedLock.endMoveOut(s);
    }

    /// @dev Marks one position token Loan Defaulted.
    function _markDefaulted(uint256 tokenId, uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaipakamNFTFacet.updateNFTStatus.selector,
                tokenId,
                loanId,
                LibVaipakam.LoanPositionStatus.LoanDefaulted
            ),
            NFTStatusUpdateFailed.selector
        );
    }

    // --- Internal ---------------------------------------------------------

    /// @dev Soft-fail adapter failover for the claim-time retry, moved
    ///      unchanged from ClaimFacet (S2a). The try-list is `memory` because
    ///      {retryFallbackSwap} ABI-decodes it from the self-call.
    ///      It is deliberately NOT {LibSwap.swapWithFailover}, which differs
    ///      in two ways: (1) an empty try-list returns `(false, 0)` here before
    ///      the loop, with no `SwapAllAdaptersFailed`; (2) when every listed
    ///      venue is governance-disabled, this loop emits
    ///      `SwapAllAdaptersFailed` and returns `(false, 0)`, where LibSwap
    ///      reverts `NoEnabledSwapRoute` (#1005, which guards the fallback
    ///      ENTRY against a zero-attempt forced close). A retry that
    ///      soft-fails leaves the in-kind distribution as the outcome; the
    ///      callers never pass an empty list.
    ///      Each attempt IS {LibSwap.attempt}, the one every failover shares
    ///      (#2472): exact-scope approvals, its own call frame, and an
    ///      EXACT-input delivery rule. The retry sells the whole recorded
    ///      custody, so an attempt that would spend less than `inputAmount`,
    ///      or deliver less than it reports, is unwound as a failed attempt
    ///      rather than leaving the remainder on the Diamond after the custody
    ///      row has been debited in full; if every route fails that way the
    ///      retry soft-fails into the in-kind distribution like any other.
    ///      Only the loop shape differs from LibSwap, never the attempt.
    function _swapWithFailoverMem(
        uint256 loanId,
        address inputToken,
        address outputToken,
        uint256 inputAmount,
        uint256 minOutputAmount,
        address recipient,
        LibSwap.AdapterCall[] memory calls
    ) internal returns (bool, uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 registered = s.swapAdapters.length;
        if (registered == 0) revert LibSwap.NoSwapAdaptersConfigured();
        uint256 n = calls.length;
        if (n == 0) return (false, 0);

        LibSwap.Sale memory sale = LibSwap.Sale(
            loanId, inputToken, outputToken, inputAmount, minOutputAmount, recipient, true
        );
        for (uint256 i = 0; i < n; ++i) {
            uint256 idx = calls[i].adapterIdx;
            if (idx >= registered) {
                revert LibSwap.AdapterIndexOutOfRange(idx, registered);
            }
            address adapter = s.swapAdapters[idx];
            // #633 — skip a governance-paused venue (mirrors LibSwap.swapWithFailover),
            // so the per-venue kill-switch also covers claim/backstop retry swaps.
            if (s.swapAdapterDisabled[adapter]) continue;
            (bool ok, uint256 out_, ) = LibSwap.attempt(sale, idx, adapter, calls[i].data);
            if (ok) return (true, out_);
        }
        emit LibSwap.SwapAllAdaptersFailed(loanId);
        return (false, 0);
    }
}
