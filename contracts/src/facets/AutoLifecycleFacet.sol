// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibAdvance} from "../libraries/LibAdvance.sol";
import {LibRefinanceRequest} from "../libraries/LibRefinanceRequest.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {LibDueWindow} from "../libraries/LibDueWindow.sol";
import {LibIntentTerms} from "../libraries/LibIntentTerms.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibKeeperReward} from "../libraries/LibKeeperReward.sol";
import {LibPrepayCleanup} from "../libraries/LibPrepayCleanup.sol";
import {LibInteractionRewards} from "../libraries/LibInteractionRewards.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {FeeEntitlementFacet} from "./FeeEntitlementFacet.sol";
import {AutoExtendChargeFacet} from "./AutoExtendChargeFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title AutoLifecycleFacet
 * @author Vaipakam Developer Team
 * @notice T-092 — the in-place loan extension (`extendLoanInPlace`), its
 *         extension window and its extension reserve. The consent surface
 *         (auto-lend, auto-refinance and auto-extend settings and their
 *         reads) moved to `AutoLifecycleSettingsFacet` in #3410, along the
 *         settings / execution seam, because this facet had reached EIP-170.
 *
 *         Where each auto-lifecycle flow executes:
 *
 *           - Auto-refinance: a refinance-tagged borrower offer,
 *             completed atomically by its accept or matched fill
 *             (`RefinanceFacet`). The per-loan caps (set through
 *             `AutoLifecycleSettingsFacet`) bind
 *             every such offer at create and at accept or match
 *             (`LibAutoRefinanceCheck`), so no route can take the
 *             borrower to a worse rate than they pre-approved.
 *
 *           - Auto-extend: `extendLoanInPlace`, here. It reads both
 *             sides' per-loan extend caps, charges the elapsed interest,
 *             updates the loan's term and rate in place (no NFT churn),
 *             and pays the keeper via `LibKeeperReward.payVpfiReward`.
 *
 *           Auto-lend is the funded standing intent (LenderIntentFacet);
 *           the old per-user opt-in marker was retired in #3691.
 *
 * @dev    Sanctions gating: the extension screens the caller and both
 *         position holders (Tier-1). The settings facet gates its setters
 *         the same way.
 */
contract AutoLifecycleFacet is DiamondReentrancyGuard, DiamondPausable {
    // ─── Events ──────────────────────────────────────────────────────
    //
    // The consent events (the five caps events)
    // moved with their setters to `AutoLifecycleSettingsFacet` in #3410.

    // #3681 — the reserve's funding and withdrawal (and their events) moved
    // to `StandingInstructionFacet`, which owns the loan reserve now that it
    // also pays the standing instructions. The extension's charge (the
    // reserve draw, the interest routing and the added initiation fee) and
    // its events `ExtendChargeDrawn` / `ExtensionFeeCharged` and error
    // `ExtensionFeeAboveCap` moved to `AutoExtendChargeFacet` when this
    // facet passed EIP-170.

    // ─── Errors ──────────────────────────────────────────────────────

    /// @notice Returned when the caller is not the borrower-NFT owner.
    error NotBorrowerNftOwner();
    /// @notice Returned when the caller is not the lender-NFT owner.
    error NotLenderNftOwner();
    /// @notice Returned when the loan isn't Active.
    error LoanNotActive();
    /// @notice T-092 Phase 3 (#503) — extendLoanInPlace called on a
    ///         loan with a non-None periodic-interest cadence. Same
    ///         reasoning as `RefinanceFacet`'s settle-first guard:
    ///         the executor must NOT roll the start time forward
    ///         while an unsettled periodic obligation exists.
    error PeriodicCadenceMustSettleFirst();
    /// @notice T-092 Phase 3 — extendLoanInPlace can only modify
    ///         ERC20 loans (NFT rental extension would require NFT
    ///         custody changes; out of scope for Phase 3).
    error UnsupportedAssetTypeForExtend();
    /// @notice T-092 Phase 3 — neither side has consented to auto-
    ///         extend, or the cap was set by a non-current NFT
    ///         holder (staleness fence). The new NFT owner must
    ///         explicitly re-set caps before a keeper can extend.
    error BothSideAutoExtendRequired();
    /// @notice #3934 (K3) — the two sides' rate limits have no rate in
    ///         common: the higher minimum is above the lower maximum.
    error AutoExtendRateOutOfBand();
    /// @notice #3934 (K3) — not one whole day fits before the earlier of
    ///         the latest dates the two sides allow (and an intent loan's
    ///         lend-until time, {LibIntentTerms.extensionBound}).
    error AutoExtendExpiryExceedsCap();
    /// @notice T-092 Phase 3 — the term the rule gives exceeds the
    ///         protocol's `cfgMaxOfferDurationDays` ceiling. Mirrors
    ///         the duration bound `OfferCreateFacet` enforces on
    ///         fresh offers; without this an extension could bypass
    ///         the long-duration interest-formula invariant that the
    ///         duration cap exists to protect.
    error AutoExtendDurationOutOfRange();
    /// @notice #2738 — extend called before the loan's extension window
    ///         opens ({getAutoExtendWindow}). The window opens the loan's
    ///         continuation lead ({LibDueWindow.lead}: the shorter of three
    ///         days and half the term, #4424) before its effective maturity,
    ///         so a loan is re-termed (interest settled, start reset, rate
    ///         moved) only in the later half of the term both parties
    ///         agreed, never early in it.
    /// @param  opensAt The earliest timestamp an extension is accepted.
    error AutoExtendWindowNotOpen(uint256 opensAt);
    /// @notice #2738 — the proposed term would make the loan defaultable
    ///         sooner than it is now: its new end plus the grace its new
    ///         duration earns falls before the current grace end. A short
    ///         new duration can land in a smaller grace bucket, so a later
    ///         end alone does not protect the borrower's grace time.
    /// @param  newGraceEnd The grace end the proposed term would give.
    /// @param  graceEnd    The loan's grace end now.
    error ExtensionShortensGrace(uint256 newGraceEnd, uint256 graceEnd);
    /// @notice Codex round-4 P1 — loan is past its
    ///         `oldEndTime + gracePeriod(durationDays)` window, which
    ///         is the point at which `DefaultedFacet.triggerDefault`
    ///         is the intended resolution. Extension at this point
    ///         would let an authorised keeper undo a defaultable
    ///         state and salvage a loan the lender is owed a default
    ///         payout on.
    error ExtensionGraceExpired();
    /// @notice Codex round-4 P2 — proposed `newEndTime` is not
    ///         strictly after `oldEndTime`. An "extension" that
    ///         shortens the loan would let a compromised keeper turn
    ///         an extend consent into an early-maturity / default
    ///         vector.
    error ExtensionMustExtend();
    /// @notice T-092 #508 — the admin auto-extend kill switch is off (the
    ///         auto-lend one moved to `AutoLifecycleSettingsFacet`, #3410).
    error AutoExtendDisabled();
    /// @notice #1384 — the fee-entitlement reprice cross-facet call on
    ///         extension reverted (should be unreachable: the target is a
    ///         diamond-internal storage write).
    error FeeEntitlementRepriceFailed();

    /// @notice T-092 Phase 3 — emitted on a successful in-place
    ///         loan extension. The position NFTs are untouched; only
    ///         the loan row's `startTime`, `interestRateBps`, and
    ///         `durationDays` change. `accruedInterest` is the
    ///         interest charged for the just-elapsed window (paid
    ///         from the borrower's vault to the lender's vault, with
    ///         the configured treasury cut applied).
    /// @dev    `caller` is the address that initiated the extension
    ///         (the keeper, or the borrower-NFT owner when extending
    ///         directly). Indexed so per-keeper / per-borrower
    ///         activity filters work without per-row args parsing.
    ///         Added in Codex round-4 P2 — without this field the
    ///         indexer can't denormalise an `actor` for the
    ///         `?actor=...` activity filter on direct extensions.
    /// @custom:event-category state-change/loan-mutation
    event LoanExtended(
        uint256 indexed loanId,
        address indexed caller,
        uint256 oldRateBps,
        uint256 newRateBps,
        uint64 oldStartTime,
        uint64 newStartTime,
        uint256 oldDurationDays,
        uint256 newDurationDays,
        uint256 accruedInterest
    );

    // ─── Extension window — #2738 ────────────────────────────────────

    /// @notice The longest lead before a loan's effective maturity at
    ///         which its extension window opens (#2738, term-scaled by
    ///         #4424): the lead is the shorter of this and half the term.
    ///         Fixed, not a governance knob: it is part of what both parties
    ///         consent to when they set their auto-extend caps.
    uint256 internal constant AUTO_EXTEND_WINDOW = LibDueWindow.MAX_LEAD;

    /// @notice #2738 — when an active loan may be extended in place: from
    ///         `opensAt` to `closesAt`, both inclusive. `opensAt` is the
    ///         loan's continuation lead (the shorter of {AUTO_EXTEND_WINDOW}
    ///         and half the term, #4424) before its effective
    ///         (pause-adjusted) maturity; `closesAt` is its effective grace end, past which
    ///         the loan may be defaulted. The keeper reads this rather than
    ///         computing the window itself, so the rule lives in one place.
    /// @dev    An extension inside the window must also leave the loan
    ///         defaultable no sooner than `closesAt`: the new end plus the
    ///         grace its new duration earns must be at least `closesAt`
    ///         ({ExtensionShortensGrace}). Both parties' caps and the admin
    ///         switch still apply; this view says only WHEN, and whether a
    ///         per-asset pause blocks it now (#3887).
    /// @param  loanId The loan.
    /// @return opensAt     Earliest timestamp `extendLoanInPlace` accepts.
    /// @return closesAt    Latest timestamp it accepts (the grace end).
    /// @return pausedAsset The loan's principal or collateral asset when it is
    ///                     paused (the principal asset when both are), which
    ///                     refuses every extension while the pause stands
    ///                     (`AssetPaused`); address(0) when neither is. A
    ///                     pause moves neither bound and ends nothing: the
    ///                     extension runs as usual if the pause lifts by
    ///                     `closesAt`.
    function getAutoExtendWindow(uint256 loanId)
        external
        view
        returns (uint64 opensAt, uint64 closesAt, address pausedAsset)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // `startTime == 0` is a loan id never opened: its zero status reads
        // as Active.
        if (loan.startTime == 0 || loan.status != LibVaipakam.LoanStatus.Active) {
            revert LoanNotActive();
        }
        (uint256 o, uint256 c) = _extendWindow(loan);
        if (LibFacet.isAssetPaused(loan.principalAsset)) {
            pausedAsset = loan.principalAsset;
        } else if (LibFacet.isAssetPaused(LibLoanCollateral.asset(loan))) {
            pausedAsset = LibLoanCollateral.asset(loan);
        }
        return (uint64(o), uint64(c), pausedAsset);
    }

    /// @dev The one statement of the extension window (#2738),
    ///      {LibAutoExtend}, read by the executor and by
    ///      {getAutoExtendWindow}.
    function _extendWindow(LibVaipakam.Loan storage loan)
        private
        view
        returns (uint256 opensAt, uint256 closesAt)
    {
        return LibAutoExtend.bounds(loan);
    }

    // The extension funding view (#2814), `getExtendFunding`, is on
    // `AutoLifecycleSettingsFacet` since Borrowing A, beside the settings it
    // reads; it sizes the charge with {LibAutoExtend.chargeAt}, the rule the
    // executor below charges by.

    // ─── extendLoanInPlace — T-092 Phase 3 (#503) executor ───────────

    /// @notice #3934 (K3) — what an extension of a loan would be now: its
    ///         rate and term by the one rule ({_plan}), and who it binds.
    struct ExtensionPlan {
        uint16 rateBps;
        uint256 durationDays;
        uint256 newEnd;
        address borrowerHolder;
        address lenderHolder;
        uint256 maxExtensionFee;
        bool automated;
    }

    /// @notice #3934 (K3) — the extension `caller` would run on `loanId` now:
    ///         the new rate and term ({LibAutoExtend.ruleRate},
    ///         {LibAutoExtend.ruleTermDays}) and, when it would refuse, the
    ///         ABI-encoded custom error {extendLoanInPlace} raises (empty when
    ///         it would run). Nothing the caller passes changes the rate or
    ///         the term; `caller` only decides whether the run is the
    ///         borrower's own (the platform switch does not apply) or an
    ///         automated one. The global pause is not reported here.
    function previewExtension(uint256 loanId, address caller)
        external
        view
        returns (uint16 rateBps, uint256 durationDays, bytes memory refusal)
    {
        try AutoLifecycleFacet(address(this)).extensionPlan(loanId, caller) returns (ExtensionPlan memory p) {
            return (p.rateBps, p.durationDays, "");
        } catch (bytes memory reason) {
            return (0, 0, reason);
        }
    }

    /// @notice #3934 (K3) — the plan {previewExtension} reports, reverting
    ///         with the refusal {extendLoanInPlace} would raise.
    function extensionPlan(uint256 loanId, address caller) external view returns (ExtensionPlan memory) {
        return _plan(LibVaipakam.storageSlot(), loanId, caller);
    }

    /// @notice Extend an active loan in place, by rule (#3934 K3): roll
    ///         `startTime` forward to now, set the rate to the loan's own
    ///         where it lies inside both sides' limits (else the midpoint of
    ///         the range they share), and the term to the borrower's term
    ///         after continuing, cut to the earlier latest date either side
    ///         allows. No NFT mint / burn — both position NFTs continue to
    ///         represent the same loanId.
    /// @dev    Open to anyone (KeeperApprovalsReviewDesign decision 5):
    ///         the caller chooses nothing, both sides' limits are the
    ///         consent, and the step runs once per window (it moves the
    ///         window). A run by anyone but the borrower-position holder's
    ///         manager is automated: refused while the platform switch is
    ///         off, and it skips a locked or replaced borrower account. No
    ///         service-capacity charge (no keeper is named). Tier-1
    ///         sanctions on the caller and both current holders.
    ///
    ///         Fund flow: accrued interest from `loan.startTime` to
    ///         `block.timestamp` is computed via
    ///         {LibEntitlement.proRataInterest}, withdrawn from the
    ///         current borrower-NFT-owner's vault (so the keeper-
    ///         driven path doesn't require any allowance from the
    ///         borrower's wallet), then split 99% / 1% to the lender
    ///         vault / treasury per the standard interest accrual
    ///         policy.
    ///
    ///         Keeper reward: an automated run is paid via
    ///         {LibKeeperReward.payVpfiReward} on the gas-based
    ///         housekeeping path. No matcher-style LIF kickback —
    ///         this isn't a "match" event, it's a lifecycle update.
    function extendLoanInPlace(uint256 loanId) external nonReentrant whenNotPaused {
        uint256 gasStart = gasleft();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        ExtensionPlan memory p = _plan(s, loanId, msg.sender);
        uint16 newRateBps = p.rateBps;
        uint256 newDurationDays = p.durationDays;
        uint256 newEndTimeUint = p.newEnd;
        address borrowerNftOwner = p.borrowerHolder;
        address lenderNftOwner = p.lenderHolder;
        uint256 oldEndTime = LibLoanClock.maturity(loan);

        // ── The charge ───────────────────────────────────────────────
        // The closing window's interest plus any late fee (split between the
        // lender side and the treasury), then the initiation fee for the added
        // term within the borrower's limit, all from the borrower-position
        // holder's vault. One self-call to AutoExtendChargeFacet, which moves
        // every token of it; priced before the row changes.
        uint256 accruedInterest = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    AutoExtendChargeFacet.chargeExtension,
                    (loanId, borrowerNftOwner, lenderNftOwner, newEndTimeUint, p.maxExtensionFee)
                ),
                bytes4(0)
            ),
            (uint256)
        );
        // Codex round-2 P1 — clear any active prepay-collateral
        // Seaport listing BEFORE the loan row is mutated. Mirrors
        // RefinanceFacet's `LibPrepayCleanup.clearActiveListing` call
        // pattern. Without this, an old listing could still be filled
        // at the post-extension state where the executor's zone
        // would re-pay an already-settled interest leg.
        LibPrepayCleanup.clearActiveListing(loan, loanId);

        // ── Update the loan row IN PLACE ─────────────────────────────
        uint256 oldRateBps = loan.interestRateBps;
        uint64 oldStartTime = loan.startTime;
        uint256 oldDurationDays = loan.durationDays;
        // Codex round-6 P2 — `LibInteractionRewards.registerLoan`
        // snapshots `(interestRateBps, durationDays)` into the per-
        // day reward accumulators at loan-init. Mutating them
        // without closing + re-registering would leave the old
        // accrual schedule running on a loan with new terms (wrong
        // per-day numeraire, wrong end day). Settle the old entry
        // as-of today and reopen with the new terms.
        //
        // Codex round-7 P2 — `borrowerClean` is true when extension
        // happens IN-TERM (before the original end time). In that
        // case the borrower paid all accrued interest as part of
        // this extension and keeps their accrued reward. After
        // `oldEndTime` (late but in-grace), `borrowerClean = false`
        // forfeits the borrower's accrued reward — matching the
        // `LibInteractionRewards.closeLoan` semantic for terminal
        // late-cure paths.
        //
        // Codex round-7 P2 — re-register against the CURRENT NFT
        // owners (borrowerNftOwner / lenderNftOwner), not the
        // original `loan.lender` / `loan.borrower`. After an NFT
        // transfer the new holders are the parties earning the
        // post-extension reward accrual.
        bool inTermExtension = block.timestamp <= oldEndTime;
        uint256 rewardResumeDay = LibInteractionRewards.closeLoanForContinuation(
            loanId,
            /* borrowerClean */ inTermExtension
        );
        // #1808 — the new rate goes through the ledger's single writer, which
        // checkpoints the old segment first, and BEFORE the new start time is
        // written: a ledger still unopened would otherwise open at the new start.
        // #3779 — the accrual restarts with the new term through the one
        // restart writer, BEFORE the rate and the start change: the closing
        // segment's gross is the settlement interest on the old terms, the
        // figure the charge above was netted from, and the settled interest
        // beyond it is carried into the new segment, so old credit never
        // covers the new segment's first period twice.
        LibInterestLedger.restartAccrual(loan, LibEntitlement.settlementInterest(loan, block.timestamp));
        LibInterestLedger.setRate(LibVaipakam.storageSlot(), loan, newRateBps);
        loan.startTime = uint64(block.timestamp);
        loan.durationDays = newDurationDays;
        // Codex round-8 P2 — only re-register when the extension is
        // in-term. After `oldEndTime`, the borrower side is forfeited
        // and `loanBorrowerEntryId[loanId]` must stay pointed at the
        // closed entry so `sweepForfeitedInteractionRewards` can
        // route the abandoned rewards to treasury. `registerLoan`
        // overwrites both pointers — calling it on a late-extension
        // loan would break the sweep. Lender side is symmetric for
        // consistency (the lender wasn't forfeited, but skipping
        // the re-register simply means no extension-period rewards
        // for either side once the loan was in late territory — a
        // conservative outcome).
        if (inTermExtension) {
            // #3171 — the continuing entries resume where the closed ones
            // stopped (today, or tomorrow for a loan opened today).
            LibInteractionRewards.registerLoanFrom(
                loanId,
                lenderNftOwner,
                borrowerNftOwner,
                loan.principalAsset,
                loan.principal,
                uint256(newRateBps),
                newDurationDays,
                rewardResumeDay
            );
        }

        // #1384 — reprice the fee entitlement for the NEW term. The extension
        // pays no fresh Full `C*` tariff, so a lender who absorbed Full at
        // origination must not keep the `+10%` yield-fee bump (#1354) on the
        // un-tariffed added term — the reprice downgrades the lender Full stamp.
        // Runs UNCONDITIONALLY (not gated on `inTermExtension`): even a late
        // in-grace extension continues to accrue future interest the stale Full
        // stamp would discount. No-op on an unstamped / non-Full loan and while
        // the M2 fee package is dark. The loan-side reward-cap (lifetime,
        // per-loanId) and the borrower stamp are deliberately left intact.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                FeeEntitlementFacet.repriceFeeEntitlementOnExtension.selector,
                loanId
            ),
            FeeEntitlementRepriceFailed.selector
        );

        // #3413 / #3710 — the terms change is marked by the loan-terms writer
        // (`LibInterestLedger.setRate` above) and any payout by the outflow
        // policy: no mark of its own here.

        emit LoanExtended(
            loanId,
            msg.sender,
            oldRateBps,
            uint256(newRateBps),
            oldStartTime,
            uint64(block.timestamp),
            oldDurationDays,
            newDurationDays,
            accruedInterest
        );

        // ── Keeper reward ────────────────────────────────────────────
        // Gas-based housekeeping reward — sanctions soft-skip applies
        // via the #494 audit's `LibKeeperReward.payVpfiReward` gate.
        // Never reverts; if the keeper is sanctioned the loan extends
        // but no payout lands.
        //
        // Codex round-3 P2 — skip the payout when the caller IS the
        // borrower-NFT owner extending their own loan. The keeper
        // reward exists to compensate THIRD-PARTY housekeeping; a
        // self-extension isn't a keeper service and would otherwise
        // let a borrower drain the 2x gas multiplier in VPFI on every
        // self-driven extend. The auth verdict above decides it, so the
        // holder's controller is excluded by the same rule as the holder.
        if (p.automated) {
            LibKeeperReward.payVpfiReward(
                msg.sender,
                keccak256("extendLoanInPlace"),
                gasStart - gasleft()
            );
        }
    }

    /// @dev #3934 (K3) — the one extension rule: every check the executor
    ///      makes before it charges, and the rate and term it applies.
    ///      Reverts with the refusal by name; {previewExtension} reports it.
    function _plan(LibVaipakam.Storage storage s, uint256 loanId, address caller)
        private
        view
        returns (ExtensionPlan memory p)
    {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        // `startTime == 0` is a loan id never opened: its zero status reads
        // as Active.
        if (loan.startTime == 0 || loan.status != LibVaipakam.LoanStatus.Active) {
            revert LoanNotActive();
        }
        // ERC20 principal only — NFT rentals would need a custody
        // change conversation; out of scope for Phase 3.
        if (loan.assetType != LibVaipakam.AssetType.ERC20) {
            revert UnsupportedAssetTypeForExtend();
        }
        // #3887 — an extension opens a new term, so it is refused while
        // either of the loan's assets is paused; the loan runs to its end and
        // the usual close-out paths apply.
        LibFacet.requireLoanAssetsNotPaused(loan);
        // Mirrors RefinanceFacet's settle-first guard. A loan with an
        // unsettled periodic interest cadence can't have its start
        // time rolled forward without erasing the old lender's
        // outstanding period claim.
        if (loan.periodicInterestCadence != LibVaipakam.PeriodicInterestCadence.None) {
            revert PeriodicCadenceMustSettleFirst();
        }
        // Codex round-1 P2 — block extension while a swap-to-repay intent has
        // the loan's collateral committed.
        LibVaipakam.assertNoLiveIntentCommit(loanId);
        // #2407 — refused while a live refinance request targets the loan.
        LibRefinanceRequest.assertNone(loanId);
        // #2738 / #4424 — the one extension window ({_extendWindow}): it
        // opens the term-scaled lead before the effective maturity and closes at the
        // grace end, past which the default is the lender's resolution.
        (uint256 windowOpensAt, uint256 graceEndNow) = _extendWindow(loan);
        if (block.timestamp < windowOpensAt) revert AutoExtendWindowNotOpen(windowOpensAt);
        if (block.timestamp > graceEndNow) revert ExtensionGraceExpired();

        // ── Who runs it, and sanctions on every party ────────────────
        p.borrowerHolder = LibPositionNFT.ownerOf(loan.borrowerTokenId);
        p.lenderHolder = LibPositionNFT.ownerOf(loan.lenderTokenId);
        address borrowerManager = LibProtectedAccount.manager(p.borrowerHolder);
        // #3175 (owner decision 2026-11-05, "Free borrower") — the admin
        // switch stops only the AUTOMATED extension; the borrower-position
        // holder's manager extending directly is never blocked by it.
        p.automated = caller != address(this) && caller != borrowerManager;
        if (p.automated && !s.protocolCfg.cfgAutoExtendEnabled) revert AutoExtendDisabled();
        LibVaipakam.assertMayOpenScreen(caller);
        LibVaipakam.assertMayOpenScreen(p.borrowerHolder);
        LibVaipakam.assertMayOpenScreen(p.lenderHolder);
        // #3734 / #3864 — an extension starts a new term, so it asks the
        // opening rule and both sides' acceptance of the Terms in force.
        LibTerms.requireMayOpen(borrowerManager);
        LibTerms.requireMayOpen(LibProtectedAccount.manager(p.lenderHolder));
        // #3760 — never while an advance is open on the lender position.
        LibAdvance.requireNoOpenAdvance(s, loanId);

        // ── Both-side consent and its staleness fence ────────────────
        // Borrowing A ruling 2 — the borrower's limits are the borrowing's.
        // An automated run skips a locked or retired account (ruling 5); the
        // manager acting directly is that account's own consent. A consent
        // counts only while its setter still manages the holder.
        uint256 b = LibBorrowing.current(s, loanId);
        LibVaipakam.BorrowerExtendLimits memory bc = _borrowerLimits(s, loanId);
        LibVaipakam.AutoExtendCaps storage lc = s.autoExtendLenderCaps[loanId];
        if (
            !bc.enabled || !lc.enabled || bc.setter != borrowerManager
                || (p.automated && _accountHeld(p.borrowerHolder))
                || lc.setter != LibProtectedAccount.manager(p.lenderHolder)
        ) revert BothSideAutoExtendRequired();
        p.maxExtensionFee = bc.maxExtensionFee;

        // ── The rate, by rule ────────────────────────────────────────
        bool ok;
        (ok, p.rateBps) = LibAutoExtend.ruleRate(
            loan.interestRateBps, lc.minRateBps, lc.maxRateBps, bc.minRateBps, bc.maxRateBps
        );
        if (!ok) revert AutoExtendRateOutOfBand();

        // ── The term, by rule ────────────────────────────────────────
        // Each side states an explicit latest date (a zero is a cap never
        // set, never "no limit"); an intent's lend-until time bounds it too
        // while the intent's owner holds the lender position (#3618).
        uint256 latest = lc.maxNewExpiry < bc.maxNewExpiry ? lc.maxNewExpiry : bc.maxNewExpiry;
        {
            uint64 lendUntil = LibIntentTerms.extensionBound(loan);
            if (lendUntil != 0 && lendUntil < latest) latest = lendUntil;
        }
        (uint16 baseTerm,) = LibAutoExtend.termAfterContinuing(s.borrowings[b]);
        p.durationDays = LibAutoExtend.ruleTermDays(block.timestamp, baseTerm, latest);
        if (p.durationDays == 0) revert AutoExtendExpiryExceedsCap();
        // Codex round-1 P2 — the duration bound fresh offers carry.
        uint256 maxDurationDays = LibVaipakam.cfgMaxOfferDurationDays();
        if (maxDurationDays != 0 && p.durationDays > maxDurationDays) revert AutoExtendDurationOutOfRange();
        p.newEnd = block.timestamp + p.durationDays * LibVaipakam.ONE_DAY;
        // Codex round-4 P2 — an extension must strictly extend the loan.
        if (p.newEnd <= LibLoanClock.maturity(loan)) revert ExtensionMustExtend();
        // #2738 — and never make it defaultable sooner: the new term carries
        // no pause credit, so its grace end is its end plus the grace its new
        // duration earns.
        uint256 newGraceEnd = p.newEnd + LibVaipakam.gracePeriod(p.durationDays);
        if (newGraceEnd < graceEndNow) revert ExtensionShortensGrace(newGraceEnd, graceEndNow);
    }

    /// @dev The borrower's extension limits in force for `loanId`: the
    ///      borrowing's it counts in (a raise counts only once its protected
    ///      delay has passed), or an empty (disabled) record when it counts
    ///      in none.
    function _borrowerLimits(LibVaipakam.Storage storage s, uint256 loanId)
        private
        view
        returns (LibVaipakam.BorrowerExtendLimits memory)
    {
        return LibStandingInstructions.extendCapsInForce(s.borrowings[LibBorrowing.current(s, loanId)]);
    }

    /// @dev True when `account` is a protected account that is locked or
    ///      was replaced: an automated step on its behalf skips it.
    function _accountHeld(address account) private view returns (bool) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        return c.locked || c.retired;
    }
}
