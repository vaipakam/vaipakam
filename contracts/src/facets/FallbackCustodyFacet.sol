// src/facets/FallbackCustodyFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibInKindRate} from "../libraries/LibInKindRate.sol";
import {LibFallbackCustody} from "../libraries/LibFallbackCustody.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibBorrowerCollateralClaim} from "../libraries/LibBorrowerCollateralClaim.sol";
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
import {LibForcedSaleBook} from "../libraries/LibForcedSaleBook.sol";
import {LibForcedSaleSplit} from "../libraries/LibForcedSaleSplit.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibFallbackEnd} from "../libraries/LibFallbackEnd.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {ForcedSalePreviewFacet} from "./ForcedSalePreviewFacet.sol";
import {LibPausable, DiamondPausable} from "../libraries/LibPausable.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";

/**
 * @title  FallbackCustodyFacet
 * @author Vaipakam Developer Team
 * @notice The one host for liquidation-fallback custody (#1566 slice 2):
 *         entering FallbackPending when a liquidation or default swap fails
 *         ({enterFallback}), the claim-time sale ({retryFallbackSwap}),
 *         the in-kind split distribution ({disposeFallbackCustody}), and the
 *         single read of where that custody rests ({getFallbackCustody}).
 * @dev    Why a facet of its own:
 *         - One home per rule. RiskFacet and DefaultedFacet each carried a
 *           copy of the fallback entry (`_fullCollateralTransferFallback`)
 *           whose code was identical, and ClaimFacet carried the claim-time
 *           sale and the in-kind distribution. Each is
 *           written once, here, so the ORDER of each multi-step custody move
 *           is written in one place.
 *         - EIP-170. RiskFacet, DefaultedFacet and PrecloseFacet sit within a
 *           few hundred bytes of the limit and cannot absorb a multi-step row
 *           move (vault transfer, lien, tracked balance, event).
 *
 *         The custody rule (S2b, #2141). No user-owned asset rests in the
 *         Diamond's own balance when a transaction ends. When the sale fails,
 *         the collateral stays in `loan.borrower`'s vault under the loan's
 *         collateral lien, and the per-loan custody row (read and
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
 *         `triggerDefault`, the lender-claim paths) already holds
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
    ///         position's claim. The loan
    ///         is Defaulted; each side collects with its ordinary claim. This
    ///         is NOT a claim by either holder.
    /// @param loanId       The loan finished.
    /// @param lenderPart   Collateral held for the lender side.
    /// @param treasuryPart Collateral that reached the treasury (0 when the
    ///                     token refused it and the slice parked for the
    ///                     treasury; `TreasuryShareParked` then names it).
    /// @param borrowerPart The collateral recorded for the borrower position's
    ///                     claim: the split's rest and any top-up that did
    ///                     not cure the loan.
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
    ///         the snapshot total (a split that does not sum to the
    ///         collateral, or a row a previous episode left non-zero), and by
    ///         {disposeFallbackCustody} when a non-zero row is not exactly the
    ///         three slices it is about to move.
    /// @param loanId        The loan.
    /// @param snapshotTotal Lender + treasury + borrower collateral recorded.
    /// @param held          The custody row.
    error FallbackSnapshotMismatch(uint256 loanId, uint256 snapshotTotal, uint256 held);

    /// @notice A loan can't enter the fallback: its collateral is not all in
    ///         the borrower's vault under the loan's lien.
    /// @param needed    The loan's collateral.
    /// @param inVault   What the borrower's vault really holds of the asset.
    /// @param underLien What the loan's lien locks there.
    error FallbackCollateralMissing(uint256 loanId, uint256 needed, uint256 inVault, uint256 underLien);


    // --- Access -----------------------------------------------------------

    /// @notice A Diamond-internal entry was called from outside the Diamond.
    /// @dev    Same name and signature as the `onlyDiamondInternal` error of
    ///         {EncumbranceMutateFacet} and VaultFactoryFacet, so the selector
    ///         is shared and decoders already know it.
    /// @notice No route the claim brought sold the collateral, so the claim is
    ///         undone: bring other routes, or claim without routes to take the
    ///         split in kind.
    error FallbackSaleNotFilled(uint256 loanId);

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

    // --- The way in -------------------------------------------------------

    // --- Entry ------------------------------------------------------------

    /// @notice Enter FallbackPending for a loan whose liquidation or default
    ///         sale failed: take its collateral into custody where it stands,
    ///         in `loan.borrower`'s vault under the lien, record the README §7
    ///         three-way split and both claim rows in collateral units,
    ///         transition Active -> FallbackPending, set both position NFTs'
    ///         status, emit the entry events. No token moves, so a token that
    ///         refuses every transfer cannot stop a loan from ending.
    /// @dev    The single fallback producer, for RiskFacet and DefaultedFacet.
    ///         Caller precondition: the failed sale was undone, so the whole
    ///         collateral is in the vault and under the loan's lien.
    ///         The order is load-bearing:
    ///         1. {_custodyInPlace}: the vault's real balance and the loan's
    ///            lien both cover the whole collateral, then the row is
    ///            credited for it (`Entered`).
    ///         2. Write the snapshot and the claim rows (the split sums to
    ///            `loan.collateralAmount`, {LibFallback.computeFallbackEntitlements}),
    ///            computed on the custody actually held, so the waterfall
    ///            gives the lender their due first out of what exists.
    ///            Then the check that the row equals the snapshot total, so
    ///            the row and the split agree from birth.
    ///         3. The Active -> FallbackPending transition. Its exclusion sync
    ///            installs the FallbackPending clause (VPFI collateral), which
    ///            refreshes the borrower's tier record at the vault balance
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

        _custodyInPlace(s, loan, loanId);

        (
            uint256 lenderCol,
            uint256 treasuryCol,
            uint256 borrowerCol,
            uint256 lenderPrincDue,
            uint256 treasuryPrincDue,
            LibFallback.Rate memory r
        ) = LibFallback.computeFallbackEntitlements(address(this), loan, loanId);

        s.fallbackSnapshot[loanId] = LibVaipakam.FallbackSnapshot({
            lenderCollateral: lenderCol,
            treasuryCollateral: treasuryCol,
            borrowerCollateral: borrowerCol,
            lenderPrincipalDue: lenderPrincDue,
            treasuryPrincipalDue: treasuryPrincDue,
            active: true,
            lenderBonusDue: LibFallback.lenderBonus(loan)
        });
        // An advance on the position, and past lenders with unpaid interest,
        // take their parts of the lender's slice at the rate this split used.
        if (LibInKindRate.needed(s, loanId)) {
            LibInKindRate.record(s, loanId, LibLoanCollateral.asset(loan), r);
        }

        // Record claims in collateral units. A claim that sells rewrites
        // these to principal-asset amounts; a claim without routes moves the
        // collateral out of the borrower's vault per this split.
        LibLenderSide.setFinal(s, loanId, LibVaipakam.ClaimInfo({
            asset: LibLoanCollateral.asset(loan),
            amount: lenderCol,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: false
        }));
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: LibLoanCollateral.asset(loan),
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
        // s.fallbackSnapshot[loanId] respectively.
        emit LiquidationFallback(loanId);
        emit LiquidationFallbackSplit(loanId);
        emit FallbackEndScheduled(loanId, block.timestamp, waitSeconds);
    }

    // --- Claim-time sale --------------------------------------------------

    /// @notice The second try of the sale, at the lender's claim: sells the
    ///         collateral the caller's routes were quoted for out of the
    ///         fallback custody in `loan.borrower`'s vault, for the principal
    ///         asset, and divides the proceeds. It follows the one plan every
    ///         forced sale does (`ForcedSaleKind.FallbackRetry`, read from
    ///         `ForcedSalePreviewFacet.previewForcedSale`): it sells what the
    ///         debt and the handling charge need now and no more, under the
    ///         one floor rule. It sells, or it reverts and nothing changed.
    /// @dev    In order:
    ///         1. The plan. A quote outside its range is refused by name
    ///            (`ForcedSaleFacet.ForcedSaleQuoteOutOfRange`), and so is a
    ///            record with no custody left (`ForcedSaleNotDue`). A legacy
    ///            row fails closed (`FallbackCustodyNotVaultHeld`).
    ///         2. The pull: a {_moveOut} (`RetryPulled`) of the quoted amount.
    ///            Only the custody row is drawn on, never a top-up, which
    ///            shares the vault and the lien but is owed to the borrower.
    ///            The minimum and the sale act on what reached the Diamond
    ///            (#2440), so a token that delivers less than it sends is
    ///            never made up from the Diamond's other balance.
    ///         3. The sale, through the failover every forced sale uses. When
    ///            no route fills, {FallbackSaleNotFilled} undoes the claim:
    ///            the caller may bring other routes, or none and take the
    ///            split in kind.
    ///         4. What was not needed is kept for the borrower: the row is
    ///            debited (`RetainedForBorrower`) and the tokens stay in the
    ///            vault under the lien, which the lender's claim folds into
    ///            the borrower's. The proceeds are booked as at every forced
    ///            sale that ends a loan ({LibForcedSaleSplit},
    ///            {LibForcedSaleBook.bookTerminal}), with no reward for the
    ///            caller, and `ForcedSaleSettled` states every figure.
    /// @param loanId     The FallbackPending loan.
    /// @param quoted     The collateral the routes were quoted for.
    /// @param retryCalls Caller-ranked adapter try-list.
    /// @param caller     Who submitted the claim, for the event.
    function retryFallbackSwap(
        uint256 loanId,
        uint256 quoted,
        LibSwap.AdapterCall[] calldata retryCalls,
        address caller
    ) external onlyDiamondInternal {
        LibFallbackCustody.requireVaultHeld(loanId);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        ForcedSaleFacet.ForcedSalePlan memory plan = _retryPlan(loanId, quoted);
        uint256 unsold = LibFallbackCustody.held(loanId) - quoted;

        address c = LibLoanCollateral.asset(loan);
        uint256 sold =
            _moveOut(s, loanId, loan.borrower, c, quoted, LibFallbackCustody.Move.RetryPulled, address(this));
        uint256 minOut = (LibFallback.expectedSwapOutput(address(this), c, loan.principalAsset, sold)
            * (LibVaipakam.BASIS_POINTS - plan.floorBps)) / LibVaipakam.BASIS_POINTS;
        (bool ok, uint256 proceeds,) = LibSwap.swapWithFailover(
            loanId, c, loan.principalAsset, sold, minOut, address(this), retryCalls
        );
        if (!ok) revert FallbackSaleNotFilled(loanId);

        LibFallbackCustody.debit(loanId, unsold, LibFallbackCustody.Move.RetainedForBorrower, loan.borrower);
        _settleRetry(s, loan, plan, [unsold, sold, proceeds, minOut], caller);
    }

    /// @dev The one forced-sale plan for the second try, and the check of the
    ///      caller's quote against it.
    function _retryPlan(uint256 loanId, uint256 quoted)
        private
        view
        returns (ForcedSaleFacet.ForcedSalePlan memory plan)
    {
        ForcedSaleFacet.ForcedSaleKind kind = ForcedSaleFacet.ForcedSaleKind.FallbackRetry;
        plan = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeCall(ForcedSalePreviewFacet.previewForcedSale, (loanId, kind)), bytes4(0)
            ),
            (ForcedSaleFacet.ForcedSalePlan)
        );
        if (plan.sell == 0) revert ForcedSaleFacet.ForcedSaleNotDue(loanId, uint8(kind));
        if (quoted < plan.sell || quoted > plan.maxSell) {
            revert ForcedSaleFacet.ForcedSaleQuoteOutOfRange(loanId, quoted, plan.sell, plan.maxSell);
        }
    }

    /// @dev Divides a filled try's proceeds and states every figure of the
    ///      sale. The debt is the loan's own, read now; the record's lender
    ///      due carries the premium of the split in kind, which a sale that
    ///      works doesn't pay. `f` = collateral kept for the borrower,
    ///      collateral sold, proceeds, minimum demanded.
    function _settleRetry(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        ForcedSaleFacet.ForcedSalePlan memory plan,
        uint256[4] memory f,
        address caller
    ) private {
        uint256 loanId = loan.id;
        LibForcedSaleSplit.Split memory sp = LibForcedSaleSplit.split(
            plan.debt, f[2], 0, loan.liquidationHandlingFeeBps
        );
        (uint256 lenderPaid, uint256 borrowerExtra, uint256 treasuryInterest) =
            LibForcedSaleBook.bookTerminal(s, loanId, loan, sp);
        // No collateral is named in the claim row yet: what the sale left and
        // any top-up, still under the loan's lien, are folded into it by the
        // lender's claim.
        s.borrowerClaims[loanId] = LibVaipakam.ClaimInfo({
            asset: loan.principalAsset,
            amount: 0,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            claimed: true
        });
        emit ForcedSaleFacet.ForcedSaleSettled(
            loanId,
            uint8(ForcedSaleFacet.ForcedSaleKind.FallbackRetry),
            plan.debt,
            plan.need,
            f[1],
            f[2],
            lenderPaid,
            sp.fee,
            0,
            borrowerExtra,
            f[0],
            f[3] >= plan.need,
            caller,
            treasuryInterest
        );
    }

    // --- In-kind distribution ---------------------------------------------

    /// @notice Moves the recorded fallback split out of `loan.borrower`'s
    ///         vault: the treasury slice to the treasury, the lender slice
    ///         vault to vault into `lenderSliceOwner`'s vault, and the
    ///         borrower residual stays in place, still under the lien.
    /// @dev    Used by the lender claim that brings no routes. The lender slice goes into the stored lender's
    ///         vault, labelled `ToLender`. Each departing slice is a {_moveOut}: row debit,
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
    ///         moved, so a caller never re-reads a snapshot field for them.
    ///         Fail closed on a legacy row. A zero row returns `(0, 0, 0)`
    ///         with nothing moved: a snapshot a partial internal match scaled
    ///         to nothing, whose proceeds already sit in `heldForLender`. The
    ///         row also bounds a repeat: a second call finds it at 0.
    /// @param loanId The FallbackPending loan whose snapshot is distributed.
    /// @return toTreasury          Collateral that reached the treasury now (0 when the
    ///                             token refused it and the slice parked in the
    ///                             borrower's vault for the treasury).
    /// @return toLenderSlice       Collateral moved into the stored lender's vault.
    /// @return retainedForBorrower Collateral left in the borrower's vault under the lien.
    function disposeFallbackCustody(uint256 loanId)
        external
        onlyDiamondInternal
        returns (uint256 toTreasury, uint256 toLenderSlice, uint256 retainedForBorrower)
    {
        (toTreasury, toLenderSlice, retainedForBorrower) = _dispose(loanId, false);
    }

    /// @dev The in-kind split, written once for {disposeFallbackCustody} and
    ///      {finishFallbackInKind}. `parkLender` selects how the lender slice
    ///      leaves: false = the claim's {_moveOut}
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
    function _dispose(uint256 loanId, bool parkLender) private returns (uint256 toTreasury, uint256 toLenderSlice, uint256 retainedForBorrower) {
        LibFallbackCustody.requireVaultHeld(loanId);
        uint256 held = LibFallbackCustody.held(loanId);
        if (held == 0) return (0, 0, 0);

        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loanId];
        address borrower = loan.borrower;
        address c = LibLoanCollateral.asset(loan);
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
        toTreasury = _treasurySliceOrPark(loanId, borrower, c, toTreasury);
        toLenderSlice = parkLender
            ? _lenderSliceOrPark(loanId, toLenderSlice)
            : _moveOut(s, loanId, borrower, c, toLenderSlice, LibFallbackCustody.Move.ToLender, loan.lender);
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
    ///         3. Clears the snapshot.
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
        (uint256 toTreasury, uint256 toLender,) = _dispose(loanId, true);
        // #3760 — booked as the claim's in-kind settlement does: an open
        // advance takes its part of the slice at the fallback's own rate (a
        // parked slice is split when it is released), the row keeps the rest.
        LibLenderSide.settleFinalInKind(s, loanId, toLender);

        // 3. The episode is over.
        s.fallbackSnapshot[loanId].active = false;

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
        uint256 borrowerOwed = LibBorrowerCollateralClaim.record(loanId);

        // 6. Both tokens read Loan Defaulted until their claims close them.
        _markDefaulted(loan.lenderTokenId, loanId);
        _markDefaulted(loan.borrowerTokenId, loanId);

        emit FallbackFinishedInKind(loanId, toLender, toTreasury, borrowerOwed, msg.sender);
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

    /// @dev The entry's custody: the collateral already stands in
    ///      `loan.borrower`'s vault under the loan's lien, so only the row
    ///      records it. Both must cover the whole collateral: the row is a
    ///      claim on real tokens this loan alone holds.
    function _custodyInPlace(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan, uint256 loanId) private {
        address asset = LibLoanCollateral.asset(loan);
        uint256 amount = LibLoanCollateral.amount(loan);
        uint256 inVault = IERC20(asset).balanceOf(s.userVaipakamVaults[loan.borrower]);
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        uint256 underLien = lien.released ? 0 : lien.amount;
        if (inVault < amount || underLien < amount) {
            revert FallbackCollateralMissing(loanId, amount, inVault, underLien);
        }
        LibFallbackCustody.credit(loanId, amount, LibFallbackCustody.Move.Entered, loan.borrower);
    }

    /// @dev The row must equal the snapshot total: the custody discriminator
    ///      ({LibFallbackCustody.isLegacy}) stays false and no unit of the row
    ///      is attributed to no slice.
    function _requireSnapshotMatchesRow(uint256 loanId) private view {
        uint256 total = LibFallbackCustody.snapshotTotal(loanId);
        uint256 row = LibFallbackCustody.held(loanId);
        if (total != row) revert FallbackSnapshotMismatch(loanId, total, row);
    }

    /// @dev The one move-out sequence for every slice that leaves the
    ///      borrower's vault (see the contract header for why the order is
    ///      fixed): row debit, lien decrement by the same amount, then the
    ///      transfer. The transfer depends on the move:
    ///      - `RetryPulled`: vault -> the Diamond under the from-side
    ///        exemption.
    ///      - `ToLender`: vault -> `to`'s vault through the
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
    ///      (`LibFacet.treasuryShareOrPark`, from the borrower's vault, open to a
    ///      listed borrower): moved to the treasury and accrued as it
    ///      arrived, or, when the token refuses the treasury, left in the
    ///      borrower's vault under a lien for the treasury. Returns what
    ///      reached the treasury now (0 when parked).
    function _treasurySliceOrPark(
        uint256 loanId,
        address borrower,
        address asset,
        uint256 amount
    ) private returns (uint256 accrued) {
        if (amount == 0) return 0;
        LibFallbackCustody.debit(loanId, amount, LibFallbackCustody.Move.ToTreasury, LibTreasury.ofUserVault(borrower));
        LibEncumbrance.decrementCollateralLien(loanId, amount);
        accrued = LibFacet.treasuryShareOrPark(1, borrower, loanId, asset, amount);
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
}
