// src/facets/ClaimFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibBorrowerCollateralClaim} from "../libraries/LibBorrowerCollateralClaim.sol";
import {LibLenderSide} from "../libraries/LibLenderSide.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibAuth} from "../libraries/LibAuth.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibCloseoutFreeze} from "../libraries/LibCloseoutFreeze.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {InteractionRewardsFacet} from "./InteractionRewardsFacet.sol";
import {LibReentrancyGuard, DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {EncumbranceMutateFacet} from "./EncumbranceMutateFacet.sol";
import {LibSwap} from "../libraries/LibSwap.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {FallbackCustodyFacet} from "./FallbackCustodyFacet.sol";
import {IClaimPartsHost, ClaimRun} from "../interfaces/IClaimPartsHost.sol";
import {IBasketInKindHost} from "../interfaces/IBasketInKindHost.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {LibLifecycle} from "../libraries/LibLifecycle.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {ClaimPartsFacet} from "./ClaimPartsFacet.sol";
import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {LenderRecoveryFacet} from "./LenderRecoveryFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {VaipakamNFTFacet} from "./VaipakamNFTFacet.sol";

/**
 * @title ClaimFacet
 * @author Vaipakam Developer Team
 * @notice This facet implements the claim-based fund distribution model for
 *         Vaipakam: fixed-rate, fixed-term lending and borrowing between users' own vaults.
 * @dev Part of the Diamond Standard (EIP-2535). Uses shared LibVaipakam storage.
 *      After a loan is resolved (Repaid, Defaulted), funds are held in vault as "claimable".
 *      Lenders present their Vaipakam NFT to claim their principal + interest (or rental fees on default).
 *      Borrowers present their Vaipakam NFT to claim their collateral (or refund on rental repay).
 *      NFTs are burned only after the respective party successfully claims.
 *      Once both parties claim (or one party has nothing to claim), the loan status is set to Settled.
 *      Treasury fees are transferred immediately at resolution time and do not go through this facet.
 *      Custom errors, ReentrancyGuard, Pausable. Cross-facet calls for vault and NFT operations.
 *      Expand for Phase 2 (e.g., partial claims, time-locked claims, NFT-based access control delegation).
 *
 *      Refresh together (#1566 slice 2): {FallbackCustodyFacet}, RiskFacet,
 *      DefaultedFacet, ClaimFacet, AddCollateralFacet, RepayFacet and
 *      RiskMatchLiquidationFacet. A FallbackPending claim self-calls
 *      {FallbackCustodyFacet.retryFallbackSwap} and
 *      {FallbackCustodyFacet.disposeFallbackCustody}; refreshing this facet
 *      without cutting that one leaves the selectors unrouted, and every
 *      FallbackPending lender claim reverts `FunctionDoesNotExist`. Since S2b the fallback custody rests
 *      in the borrower's vault under the lien, not in the Diamond: this
 *      facet never moves it itself.
 */
contract ClaimFacet is
    DiamondReentrancyGuard,
    DiamondPausable,
    DiamondAccessControl,
    IVaipakamErrors
{

    // ─── Events ──────────────────────────────────────────────────────────────

    /// @notice Emitted when a lender claims their funds.
    /// @param loanId The resolved loan ID.
    /// @param claimant The address claiming the funds (must own the lender NFT).
    /// @param asset The token address claimed.
    /// @param amount The amount claimed.
    /// @param newBothClaimed True iff the borrower side has ALSO already
    ///        claimed (or had nothing to claim) — when true the loan is
    ///        about to settle and the position NFTs are about to burn.
    ///        EventSourcingAudit §3.11 — lets cache-merge consumers update
    ///        the row's terminal-status and NFT-burn-imminent state from
    ///        this single event.
    /// @custom:event-category state-change/claim-mutation
    event LenderFundsClaimed(
        uint256 indexed loanId,
        address indexed claimant,
        address asset,
        uint256 amount,
        bool newBothClaimed
    );

    /// @notice Emitted when a borrower claims their collateral or refund.
    /// @param loanId The resolved loan ID.
    /// @param claimant The address claiming the funds (must own the borrower NFT).
    /// @param asset The token address claimed.
    /// @param amount The amount claimed.
    /// @param newBothClaimed True iff the lender side has ALSO already
    ///        claimed — see {LenderFundsClaimed} for semantics.
    /// @custom:event-category state-change/claim-mutation
    event BorrowerFundsClaimed(
        uint256 indexed loanId,
        address indexed claimant,
        address asset,
        uint256 amount,
        bool newBothClaimed
    );

    /// @notice #954 (§2.3) — emitted when `claimAsBorrower` pays out a frozen
    ///         swap-to-repay principal SURPLUS lane (parked in `loan.borrower`'s
    ///         vault for the current holder when that holder was sanctioned at
    ///         the `swapToRepayFull` close). Distinct from `BorrowerFundsClaimed`
    ///         because a single claim can owe BOTH the residual collateral lane
    ///         AND this principal-surplus lane in different assets.
    /// @param loanId   The loan whose surplus was claimed.
    /// @param claimant The delisted, sanctions-screened current borrower-NFT holder.
    /// @param asset    The principal asset paid out.
    /// @param amount   The surplus amount paid out.
    /// @custom:event-category state-change/claim-mutation
    event BorrowerSurplusClaimed(
        uint256 indexed loanId,
        address indexed claimant,
        address asset,
        uint256 amount
    );

    /// @notice #3629 — emitted when the lender-position holder takes what is
    ///         held for the position on an OPEN loan ({claimHeldForLender}).
    ///         The loan stays open; the held ledger is zero afterwards.
    /// @param loanId   The open loan.
    /// @param claimant The current lender-position holder (paid into its vault).
    /// @param asset    The asset paid (the principal asset, or a rental's prepay asset).
    /// @param amount   What reached the holder's vault.
    /// @custom:event-category state-change/claim-mutation
    event HeldForLenderClaimed(
        uint256 indexed loanId,
        address indexed claimant,
        address asset,
        uint256 amount
    );

    /// @notice Emitted when both parties have claimed and the loan is fully settled.
    /// @param loanId The now-settled loan ID.
    /// @custom:event-category state-change/loan-mutation
    event LoanSettled(uint256 indexed loanId);

    // ─── Errors ───────────────────────────────────────────────────────────────

    // NotNFTOwner inherited from IVaipakamErrors
    /// @notice Funds for this loan side have already been claimed.
    error AlreadyClaimed();
    /// @notice Nothing is claimable for this loan side.
    error NothingToClaim();
    // InvalidLoanStatus and CrossFacetCallFailed inherited from IVaipakamErrors

    // ─── External Functions ───────────────────────────────────────────────────

    /**
     * @notice Allows the lender to claim their funds after a loan is resolved.
     * @dev Caller must own the lender's Vaipakam position NFT (proven via ERC721.ownerOf).
     *      Transfers the recorded claimable amount from the lender's vault to the caller.
     *      Burns the lender's NFT after a successful claim.
     *      If the borrower has already claimed (or has nothing to claim), sets loan to Settled.
     *      Reverts if loan is Active, Settled, or already claimed.
     *      Emits LenderFundsClaimed and optionally LoanSettled.
     * @param loanId The ID of the resolved loan.
     */
    function claimAsLender(
        uint256 loanId
    ) external nonReentrant whenNotPaused {
        // No retry-swap try-list supplied — fallback collateral is
        // distributed as recorded by the original liquidation. Phase
        // 7a default behaviour for lenders who don't bring quotes.
        LibSwap.AdapterCall[] memory empty = new LibSwap.AdapterCall[](0);
        _claimAsLenderImpl(loanId, 0, empty, msg.sender);
    }

    /**
     * @notice Phase 7a counterpart to {claimAsLender}: lender (or a
     *         keeper acting on the lender's NFT) supplies a ranked
     *         retry try-list when the loan is in `FallbackPending`.
     *         Frontend / HF watcher fetches fresh quotes from 0x /
     *         1inch / UniV3 / Balancer, ranks by expected output, and
     *         submits — same shape as
     *         {RiskFacet.triggerLiquidation}'s second argument.
     *
     *         Behaviour identical to {claimAsLender} when the loan is
     *         Repaid / Defaulted (retryCalls ignored). For a
     *         `FallbackPending` loan the call sells, or it is undone
     *         whole: the first route that fills commits, and the lender
     *         and borrower claims become the sale's proceeds; when none
     *         fills, it reverts
     *         ({FallbackCustodyFacet.FallbackSaleNotFilled}) and the
     *         loan stays as it was. Claim without routes to take the
     *         split in kind instead.
     * @param loanId      Resolved loan id.
     * @param collateralAmount The collateral the routes were quoted for: an
     *                    amount in the range `previewForcedSale(loanId,
     *                    FallbackRetry)` states. Anything else is refused by
     *                    name. Read only when routes are given.
     * @param retryCalls  Caller-ranked AdapterCall[] for the sale. An empty
     *                    array is the same as {claimAsLender}.
     */
    function claimAsLenderWithRetry(
        uint256 loanId,
        uint256 collateralAmount,
        LibSwap.AdapterCall[] calldata retryCalls
    ) external nonReentrant whenNotPaused {
        // Forward calldata-typed array as memory through the impl by
        // copying. The length is bounded (~4 entries in practice) so
        // the copy cost is negligible.
        uint256 n = retryCalls.length;
        LibSwap.AdapterCall[] memory copied = new LibSwap.AdapterCall[](n);
        for (uint256 i = 0; i < n; ++i) {
            copied[i] = LibSwap.AdapterCall({
                adapterIdx: retryCalls[i].adapterIdx,
                data: retryCalls[i].data
            });
        }
        _claimAsLenderImpl(loanId, collateralAmount, copied, msg.sender);
    }

    // ─── #3629 — mid-loan claims of held payments ────────────────────────────

    /**
     * @notice Takes what is held for the lender position of an OPEN loan: every
     *         payment the loan made while it stayed open (a partial repayment,
     *         a rental day, a periodic forced sale, a partial liquidation) is
     *         held for the position and paid only through a claim (#3629).
     * @dev    Caller must hold the lender-position NFT. Tier-1 screened; a
     *         holder the sanctions registry holds as flagged is stamped as the
     *         side's fail-closed claimant first, so it cannot take the funds
     *         during an oracle outage. Pays into the holder's vault through the
     *         vault outflow policy (a protected account's delay applies there).
     *         The loan stays open; the final claim pays whatever is held later.
     * @param loanId The open loan.
     */
    function claimHeldForLender(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert InvalidLoanStatus();
        LibAuth.requireLenderNftOwner(loan);
        _stampFrozenClaimants(loanId);
        (uint256 amount, address asset) = LibLenderSide.takeHeld(s, loanId, loan);
        if (amount == 0) revert NothingToClaim();
        // #3379 B3 part 2c-3b — paid out, not renewed: the funding vault
        // counts the principal in it as back, so no later renewal can count
        // it again (no-op where that vault keeps no record of the loan).
        if (loan.assetType == LibVaipakam.AssetType.ERC20) {
            LibVaultLedger.lienReturnPaid(loan.lender, asset, loanId, amount);
        }
        LibSanctionedLock.beginMoveOut(s, loan.lender);
        uint256 paid = LibVaultOutflow.toPositionHolder(
            loan.lender, LibVaultOutflow.ERC20, asset, 0, amount, loanId, loan.lenderTokenId, OutflowReason.CLAIM
        );
        LibSanctionedLock.endMoveOut(s);
        emit HeldForLenderClaimed(loanId, msg.sender, asset, paid);
    }

    /**
     * @notice Takes what a forced sale or a collateral sale held for the
     *         borrower position of an OPEN loan (the sale's extra over what it
     *         had to cover, #3629). The terminal claim pays it too if left.
     * @dev    Caller must hold the borrower-position NFT; screened the same way
     *         as {claimHeldForLender}. Emits
     *         {LibCloseoutFreeze.BorrowerHeldExtraPaid}.
     * @param loanId The open loan.
     */
    function claimHeldForBorrower(uint256 loanId) external nonReentrant whenNotPaused {
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active) revert InvalidLoanStatus();
        LibAuth.requireBorrowerNftOwner(loan);
        _stampFrozenClaimants(loanId);
        uint256 paid = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(IClaimPartsHost.payHeldBorrowerShares, (loanId, false)), bytes4(0)
            ),
            (uint256)
        );
        if (paid == 0) revert NothingToClaim();
    }

    /// @dev Records each side's holder as its fail-closed claimant when the
    ///      sanctions registry holds it as flagged (the registry-aware rule is
    ///      hosted on {EncumbranceMutateFacet}; too heavy to inline here).
    function _stampFrozenClaimants(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(EncumbranceMutateFacet.recordSanctionsFrozenClaimantBoth.selector, loanId),
            bytes4(0)
        );
    }

    function _claimAsLenderImpl(
        uint256 loanId,
        uint256 collateralAmount,
        LibSwap.AdapterCall[] memory retryCalls,
        address claimant
    ) internal {
        // `claimant` is the caller on the holder's own claim, and the
        // holder's manager on a collection run by another (#4736,
        // {runClaim}), whose allowance was checked before this runs.
        // Tier-1 sanctions gate. Funds flow OUT to msg.sender on
        // claim — bright-line OFAC violation if the recipient is
        // sanctioned. See `LibVaipakam.isSanctionedAddress` policy
        // block for the full Tier-1/Tier-2 split. No-op when the
        // oracle is unset.
        LibVaipakam._assertNotSanctioned(claimant);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // #821 — the FREEZE is enforced by the position-NFT transfer restriction
        // (a flagged wallet can't move a position in or out of itself) plus the
        // `msg.sender` screen above (a flagged holder can't call claim). No
        // stored-`loan.lender` screen here: for NFT-rental loans the close-out
        // does NOT consolidate the stored field (`_isExcludedLive` skips
        // non-ERC-20), so a stale `loan.lender` left by a LEGITIMATE pre-flag
        // secondary-market transfer would wrongly freeze the clean current holder
        // (Codex #832 r6 P2). The transfer restriction guarantees a flagged party
        // can't be that holder, so screening the live caller is sufficient.

        // Loan must be resolved (Repaid, Defaulted, FallbackPending awaiting
        // the lender's one-shot retry, or InternalMatched). Active or already
        // Settled is rejected.
        // #585 — InternalMatched is now a claimable terminal for the lender:
        // an internal match records the matched proceeds as a lender claim
        // (RiskMatchLiquidationFacet._settleFallbackOrTransitionPostMatch),
        // which the current lender-position holder withdraws here. The
        // FallbackPending-only block below is skipped for InternalMatched
        // (no claim-time retry), so this falls straight through
        // to the standard claim-record payout.
        // #941 — the status set is {LibCloseoutFreeze.lenderClaimableStatus},
        // the rule the dashboard's claimables view reads too.
        if (!LibCloseoutFreeze.lenderClaimableStatus(loan.status)) revert InvalidLoanStatus();

        // Already-claimed guard FIRST. A successful claim retires
        // the lender position NFT, so on a double-claim attempt
        // `requireLenderNftOwner` below would revert
        // `PositionClosed` on the retired token — this guard
        // must run before it so the caller sees the precise
        // `AlreadyClaimed()` error. (`claim` is a storage pointer; a
        // claim-time full match REWRITES the record with the matched
        // proceeds (#585) — the pointer reflects that fresh value when
        // the payout reads it below.)
        LibVaipakam.ClaimInfo storage claim = s.lenderClaims[loanId];
        // A claim the token of one part refused stays open for that part
        // ({ClaimPartsFacet}), so what closes it is the side being finished.
        if (claim.claimed && LibCloseoutFreeze.lenderSideDone(s, loanId, loan)) revert AlreadyClaimed();

        // #998 S10 (#1006) — fail-closed release of sanctioned-LOCKED proceeds.
        // If this lender side was frozen at close-out because the intended
        // recipient (the current holder then) was affirmatively sanctions-flagged,
        // the release must pass a FAIL-CLOSED screen on the RECORDED frozen
        // claimant — not merely the fail-open `msg.sender` screen above. This
        // keeps a confirmed freeze from silently lifting during a sanctions-oracle
        // outage AND defeats the transfer-during-outage laundering vector (the
        // funds unlock only once the recorded party is proven de-listed, whoever
        // holds the NFT now). Ordinary (never-locked) claims carry no marker and
        // stay fail-open, so an oracle blip never bricks an honest claimant. On a
        // clean pass the marker is cleared (atomic with the payout below).
        // Central claim-gate stamp (Codex #1122-rework r3) — stamp the CURRENT
        // holder (= the ownerOf-gated claimant) if they must be frozen, BEFORE the
        // release gate below. This catches a claimant confirmed flagged after
        // close-out no matter which distribution path created this claim (fallback
        // collateral, retry top-up fold, offset borrower, …), so we don't have to
        // stamp at every scattered creation site. Registry-aware + idempotent with
        // any existing close-out marker (first-write-wins / overwrite-if-clean).
        // Routed through the cross-facet host — the registry-aware machinery is too
        // heavy to inline into this EIP-170-tight facet. Stamps BOTH holders
        // (design #1127 Class A): the claim-time fallback / retry distributions run
        // inside this call and create the OTHER side's deferred claim too, so
        // registering both here at claim time covers them without a per-distribution
        // host call (which overflowed EIP-170).
        _stampFrozenClaimants(loanId);
        {
            address frozen = LibSanctionedLock.frozenClaimant(s, loanId, true);
            if (frozen != address(0)) {
                LibVaipakam.assertNotSanctionedFailClosed(frozen);
                // P2 (Codex r3) — the recorded party just passed the fail-closed
                // screen ⇒ authoritatively clean ⇒ self-heal the global registry
                // too (not just the per-loan marker), matching the movement gate.
                LibSanctionedLock.clearConfirmedFlag(s, frozen);
                LibSanctionedLock.clearFrozenClaimant(s, loanId, true);
            }
        }

        // EC-007 — the claimant's right to the lender position is asked BEFORE
        // the claim-time fallback resolution, so nobody else can call the
        // claim entry to move the loan on.
        LibAuth.requirePositionManager(loan.lenderTokenId, claimant);

        // README §7 lines 147–151: if this loan fell back to the claim-time
        // settlement path, attempt one more liquidation before paying the
        // lender. Success rewrites claims to principal-asset amounts; failure
        // leaves them as the collateral split recorded by the fallback. Once
        // resolved, the loan is terminally Defaulted (no further cure).
        if (loan.status == LibVaipakam.LoanStatus.FallbackPending) {
            _resolveFallbackIfActive(loanId, loan, collateralAmount, retryCalls);
            // A sale ends the loan inside the resolution; the split in kind
            // leaves it FallbackPending, and it ends here.
            if (loan.status == LibVaipakam.LoanStatus.FallbackPending) {
                // #1132 (S10 central enforcement) — route through the terminalize
                // host. Both holders were already stamped at the top of this claim
                // (recordSanctionsFrozenClaimantBoth, which feeds the fail-closed
                // gate above); this register is an idempotent no-op on the reachable
                // (gate-passed, clean-lender) path, kept for structural consistency
                // + the EIP-170 saving of dropping the inlined transition body.
                LibFacet.crossFacetCall(
                    abi.encodeWithSelector(
                        EncumbranceMutateFacet.terminalizeFromAny.selector,
                        loanId,
                        LibVaipakam.LoanStatus.Defaulted
                    ),
                    bytes4(0)
                );
                // #1067 — this claim-time FallbackPending → Defaulted force IS
                // the loan's terminal: fallback ENTRY is reversible (cure back
                // to Active) so the reward close did not run there — it is
                // deferred to here. closeLoan durably closes both reward
                // sides (borrower forfeits,
                // lender keeps) and re-anchors the still-live lender NFT holder
                // BEFORE the lender NFT burns in the payout tail below.
                _closeDefaultTerminalRewards(loanId);
            }
            // #569 Gap C (round-6 P1 + round-9 P1) — fold the borrower's
            // vault collateral lien into the borrower claim. The lien
            // tracks EXACTLY the collateral sitting in loan.borrower's vault
            // owed to the borrower-position holder: the fallback snapshot
            // residual (kept liened by the in-kind distribution,
            // `FallbackCustodyFacet.disposeFallbackCustody`, which drops the
            // lien only by the slices that leave the vault, #1566 S2b)
            // PLUS any FallbackPending top-up (folded into loan.collateralAmount
            // and liened, round-4). Recording that TOTAL as the borrower
            // claim (and KEEPING the lien) lets the verified-NFT-owner
            // `claimAsBorrower` withdraw it + release atomically (with the
            // release-on-burn safety net as the structural guarantee). A bare release
            // would free it to the stored `loan.borrower`, who may have
            // transferred the position away — the drain.
            //
            // round-9 P1 — gate on Defaulted, NOT FallbackPending. A
            // claim-time SALE inside `_resolveFallbackIfActive`
            // drives the loan straight to Defaulted (leaving an
            // empty/claimed borrower row + a dangling top-up lien); the
            // old FallbackPending-only gate skipped this path, stranding
            // the top-up. The Defaulted gate covers both the no-cure
            // transition above AND the claim-time sale.
            //
            // What a second try's sale leaves over is not this claim: it is
            // held for the borrower side in its own store
            // (`LibForcedSaleBook.bookTerminal`), and `claimAsBorrower` pays
            // both. What counts, and what does not, is
            // {LibBorrowerCollateralClaim}'s rule.
            if (loan.status == LibVaipakam.LoanStatus.Defaulted) LibBorrowerCollateralClaim.record(loanId);
        }

        // The claim itself, part by part: a leg that waits with its payer, the
        // past sellers' and an advance's part, then the holder's, each paid
        // or kept on its own, and the loan settled once both sides are done.
        // The resolution above can record a claimant the check at the top did
        // not see; the payout asks again before anything is paid.
        _payLenderClaim(loanId, claimant);
    }

    /**
     * @notice Allows the borrower to claim their collateral (or rental refund) after a loan is resolved.
     * @dev Caller must own the borrower's Vaipakam position NFT (proven via ERC721.ownerOf).
     *      Transfers the recorded claimable amount from the borrower's vault to the caller.
     *      Burns the borrower's NFT after a successful claim.
     *      If the lender has already claimed (or has nothing to claim), sets loan to Settled.
     *      Reverts if loan is Active, Settled, already claimed, or nothing to claim (e.g., on default).
     *      Emits BorrowerFundsClaimed and optionally LoanSettled.
     * @param loanId The ID of the resolved loan.
     */
    function claimAsBorrower(
        uint256 loanId
    ) external nonReentrant whenNotPaused {
        _claimAsBorrowerImpl(loanId, msg.sender);
    }

    /// @dev The borrower's claim for `claimant`: the caller on the holder's
    ///      own claim, the holder's manager on a run by another (#4736).
    function _claimAsBorrowerImpl(uint256 loanId, address claimant) private {
        // Tier-1 sanctions gate. Same reasoning as claimAsLender —
        // funds flow OUT to msg.sender; sanctioned recipient blocked.
        LibVaipakam._assertNotSanctioned(claimant);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];

        // #821 — the FREEZE is the position-NFT transfer restriction plus the
        // `msg.sender` screen below (a flagged wallet can't hold/claim a borrower
        // position). No stored-`loan.borrower` screen: for NFT-rental / non-ERC-20
        // loans the close-out doesn't consolidate the stored field, so a stale
        // `loan.borrower` from a LEGITIMATE pre-flag transfer would wrongly freeze
        // the clean current holder (Codex #832 r6 P2).

        // Borrower can only claim after the loan is terminally Repaid,
        // Defaulted, or InternalMatched. FallbackPending is explicitly
        // blocked: during that window the borrower can still cure via
        // addCollateral/repayLoan, so handing them the collateral split
        // would short-circuit the cure policy.
        // #577 — InternalMatched is a terminal close: an over-collateralized
        // full internal match leaves a residual liened in loan.borrower's
        // vault with a borrowerClaims row owed to the current borrower-NFT
        // holder. Accept it here so the holder can retrieve the residual
        // (the lien is released atomically below, the same anti-drain
        // release-at-claim flow proper closes use).
        // #941 — the status set is {LibCloseoutFreeze.borrowerClaimableStatus},
        // the rule the dashboard's claimables view reads too.
        if (!LibCloseoutFreeze.borrowerClaimableStatus(loan.status)) revert InvalidLoanStatus();

        LibVaipakam.ClaimInfo storage claim = s.borrowerClaims[loanId];
        // #2795 — root rule: each lane is paid on its OWN flag, and the claim
        // refuses only when every lane is empty or claimed. A collateral row a
        // terminal wrote claimed (nothing left of the collateral) never blocks
        // a surplus row held earlier in the loan (a periodic forced sale's
        // extra).
        if (!LibCloseoutFreeze.borrowerSideOpen(s, loanId)) {
            if (claim.claimed) revert AlreadyClaimed();
            revert NothingToClaim();
        }
        // #998 S10 (#1006) — fail-closed release of sanctioned-LOCKED borrower
        // proceeds (surplus / liened collateral / residual). Mirror of the
        // lender gate: if this borrower side was frozen at close-out on an
        // affirmative flag of the intended recipient, re-screen the RECORDED
        // frozen claimant FAIL-CLOSED so the freeze survives an oracle outage and
        // the transfer-during-outage laundering vector. Ordinary claims carry no
        // marker and stay fail-open. Cleared atomically on a clean pass.
        // Central claim-gate stamp (Codex #1122-rework r3) — stamp the current
        // borrower holder (the ownerOf-gated claimant) if they must be frozen,
        // BEFORE the release gate. Catches a claimant confirmed flagged after
        // close-out regardless of which path created this borrower claim (fallback
        // collateral distribution, retry top-up fold, offset-completion borrower
        // collateral, internal-match residual, …). Registry-aware + idempotent.
        // Routed through the cross-facet host (EIP-170-tight facet). Stamps BOTH
        // holders (design #1127 Class A) so the lender side of a claim-time
        // distribution is registered here too.
        _stampFrozenClaimants(loanId);
        {
            address frozen = LibSanctionedLock.frozenClaimant(s, loanId, false);
            if (frozen != address(0)) {
                LibVaipakam.assertNotSanctionedFailClosed(frozen);
                // P2 (Codex r3) — recorded party passed the fail-closed screen ⇒
                // authoritatively clean ⇒ self-heal the global registry too.
                LibSanctionedLock.clearConfirmedFlag(s, frozen);
                LibSanctionedLock.clearFrozenClaimant(s, loanId, false);
            }
        }
        // Verify caller owns the borrower's Vaipakam position NFT
        LibAuth.requirePositionManager(loan.borrowerTokenId, claimant);

        // Each part is paid or kept on its own: the collateral, collateral
        // under the loan's lien the row does not name, money held from a sale
        // wherever it waits, and a basket's rest.
        _payBorrowerClaim(loanId, claimant);
    }

    /// @dev The lender side's claim once it is screened and authorized. In
    ///      order: the leg that waits with its payer, the past sellers' part,
    ///      an advance's, then the holder's parts, each paid or kept on its
    ///      own, and a basket's slices.
    function _payLenderClaim(uint256 loanId, address claimant) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address waiting = _bringParkedLegs(s, loanId);
        // Past sellers' parts of what has arrived leave the claim and a
        // basket's slices before the holder is paid from either. Held money
        // was shared when it arrived.
        if (s.sellerInterestClaims[loanId].length != 0) {
            LibFacet.crossFacetCall(abi.encodeCall(LenderRecoveryFacet.resolveSellerClaims, (loanId)), bytes4(0));
        }
        // A recorded claim is keyed on its asset, not its amount: a forced
        // close-out that received nothing still leaves a claim that closes the
        // position.
        if (!LibCloseoutFreeze.lenderSideOpen(s, loanId, loan)) revert NothingToClaim();
        LibLenderSide.prepareFinalClaim(s, loanId);
        // A loan opened through a standing intent frees that intent's room as
        // its proceeds go back to the lender's control.
        if (s.intentOrigin[loanId].owner != address(0)) {
            LibFacet.crossFacetCall(abi.encodeCall(LenderIntentFacet.releaseIntentExposure, (loanId)), bytes4(0));
        }
        LibCloseoutFreeze.releaseLenderFrozenVpfi(s, loanId, loan.lender);
        // A claim that names nothing to move is closed with this run.
        LibVaipakam.ClaimInfo storage row = s.lenderClaims[loanId];
        address rowAsset = row.asset;
        if (!row.claimed && row.amount == 0 && row.assetType == LibVaipakam.AssetType.ERC20) {
            LibLenderSide.consumeFinal(s, loanId);
        }
        ClaimRun memory r = _payParts(loanId, true, claimant);
        if (waiting != address(0)) r.refused = waiting;
        if (LibCloseoutFreeze.basketSlicesOpen(s, loanId)) {
            (uint256 moved, uint256 left) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(IBasketInKindHost.handOverLenderSlices, (loanId)), bytes4(0)
                ),
                (uint256, uint256)
            );
            r.paid += moved;
            if (left != 0 && r.refused == address(0)) r.refused = _firstLeft(loanId, true);
        }
        if (r.refused != address(0) && r.paid == 0) revert ClaimPartsFacet.ClaimPartsRefused(loanId, r.refused);
        bool settles = _closeIfDone(s, loanId, loan, true);
        emit LenderFundsClaimed(loanId, claimant, rowAsset, r.rowPaid, settles);
        if (settles) _settle(loan, loanId);
    }

    /// @dev The borrower side's claim once it is screened and authorized: the
    ///      collateral, money held from a sale wherever it waits, and a
    ///      basket's rest, each paid or kept on its own.
    function _payBorrowerClaim(uint256 loanId, address claimant) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibCloseoutFreeze.releaseBorrowerFrozenVpfi(s, loanId, loan.borrower);
        LibVaipakam.ClaimInfo storage row = s.borrowerClaims[loanId];
        ClaimRun memory r = _payParts(loanId, false, claimant);
        if (LibCloseoutFreeze.basketRestHeldOpen(s, loanId)) {
            (uint256 released, uint256 left) = abi.decode(
                LibFacet.crossFacetCallReturn(abi.encodeCall(IBasketInKindHost.releaseHeldRest, (loanId)), bytes4(0)),
                (uint256, uint256)
            );
            r.paid += released;
            if (left != 0 && r.refused == address(0)) r.refused = _firstLeft(loanId, false);
        }
        if (r.refused != address(0) && r.paid == 0) revert ClaimPartsFacet.ClaimPartsRefused(loanId, r.refused);
        // A row that names nothing is closed with the claim.
        if (!LibCloseoutFreeze.collateralLaneOpen(row)) row.claimed = true;
        bool settles = _closeIfDone(s, loanId, loan, false);
        emit BorrowerFundsClaimed(loanId, claimant, row.asset, r.rowPaid, settles);
        if (settles) _settle(loan, loanId);
    }

    /// @notice Close `loanId`'s lender position, and settle the loan, if
    ///         nothing is left to pay on it. No-op otherwise. Self-call only:
    ///         `BasketInKindFacet` runs it once a slice is out.
    /// @param loanId The loan.
    function closeLenderSideIfDone(uint256 loanId) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (s.lenderClaims[loanId].claimed && _closeIfDone(s, loanId, loan, true)) _settle(loan, loanId);
    }

    /// @dev The lender leg that waits with its payer, brought to the lender
    ///      side's vault. While its token refuses, or an open-loan record still
    ///      waits with a payer, the claim goes ahead with what has arrived:
    ///      past sellers and an advance take their part of that first, as they
    ///      do of what waits when it arrives (`LenderRecoveryFacet`,
    ///      `LenderSideFacet`).
    /// @return refused The asset still waiting, if any.
    function _bringParkedLegs(LibVaipakam.Storage storage s, uint256 loanId) private returns (address refused) {
        if (s.parkedHeldCount[loanId] != 0) {
            LibVaipakam.Loan storage loan = s.loans[loanId];
            refused = loan.assetType == LibVaipakam.AssetType.ERC20 ? loan.principalAsset : loan.prepayAsset;
        }
        LibVaipakam.ParkedLeg memory leg = s.parkedLenderLeg[loanId];
        if (leg.payer == address(0)) return refused;
        (bool ok, bytes memory ret) =
            LibLegAttempt.attempt(abi.encodeCall(SettlementLegFacet.releaseParkedLeg, (loanId)));
        if (ok) return refused;
        LibLegAttempt.requireRefused(
            LibLegAttempt.vaultHolds(leg.payer, uint8(leg.assetType), leg.asset, leg.tokenId, leg.amount, false, loanId),
            ret
        );
        return leg.asset;
    }

    /// @dev The holder's own parts, paid by `ClaimPartsFacet`.
    function _payParts(uint256 loanId, bool lenderSide, address claimant) private returns (ClaimRun memory) {
        return abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(IClaimPartsHost.payClaimParts, (loanId, lenderSide, claimant)), bytes4(0)
            ),
            (ClaimRun)
        );
    }

    /// @dev The first part still recorded for the side.
    function _firstLeft(uint256 loanId, bool lenderSide) private view returns (address) {
        return IClaimPartsHost(address(this)).getClaimParts(loanId, lenderSide)[0].asset;
    }

    /// @dev Once nothing is left for the side: its token reads Loan Closed and
    ///      retires.
    /// @return settles Whether the other side is done too.
    function _closeIfDone(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan, bool lenderSide)
        private
        returns (bool settles)
    {
        bool lenderDone = LibCloseoutFreeze.lenderSideDone(s, loanId, loan);
        bool borrowerDone = !LibCloseoutFreeze.borrowerSideOpen(s, loanId);
        if (!(lenderSide ? lenderDone : borrowerDone)) return false;
        uint256 token = lenderSide ? loan.lenderTokenId : loan.borrowerTokenId;
        LibFacet.crossFacetCall(
            abi.encodeCall(
                VaipakamNFTFacet.updateNFTStatus, (token, loanId, LibVaipakam.LoanPositionStatus.LoanClosed)
            ),
            NFTStatusUpdateFailed.selector
        );
        LibFacet.crossFacetCall(abi.encodeCall(VaipakamNFTFacet.retirePosition, (token)), NFTBurnFailed.selector);
        return lenderDone && borrowerDone;
    }

    function _settle(LibVaipakam.Loan storage loan, uint256 loanId) private {
        LibLifecycle.transitionFromAny(loan, LibVaipakam.LoanStatus.Settled);
        emit LoanSettled(loanId);
    }

    // ─── Internal Helpers ─────────────────────────────────────────────────────

    /// @dev Resolves a pending fallback snapshot at claim time. A claim that
    ///      brings routes sells, or is undone whole: the sale runs through
    ///      {FallbackCustodyFacet.retryFallbackSwap}, sized and limited by the
    ///      one forced-sale plan (`LibForcedSalePlan`), and its proceeds are
    ///      booked as at every forced sale that ends a loan. A claim without
    ///      routes takes the split in kind the record states: the treasury
    ///      slice goes to the treasury, the lender slice into the stored
    ///      lender's vault, and the borrower residual stays in place under the
    ///      lien.
    function _resolveFallbackIfActive(
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        uint256 collateralAmount,
        LibSwap.AdapterCall[] memory retryCalls
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.FallbackSnapshot storage snap = s.fallbackSnapshot[loanId];
        if (!snap.active) return;

        // #591 / #1566 S2b — a topped-up FallbackPending loan's vault holds two
        // things under one lien: the fallback custody (the snapshot, counted by
        // the custody row) and the AddCollateral top-up. The sale draws ONLY on
        // the custody row, so the top-up stays liened, owed to the borrower,
        // and is resolved by the Defaulted fold.
        if (retryCalls.length > 0) {
            _retryFallbackSwap(loanId, collateralAmount, retryCalls);
        } else {
            // The lender slice goes into the STORED lender's vault, where the
            // lender claim's payout withdraws it to the verified NFT owner.
            // #2440 — the claim names the slice the vault received.
            // #3760 — an open advance takes its part of the slice at the
            // fallback's own rate (LenderCashOutDesign §6.6).
            LibLenderSide.settleFinalInKind(
                s, loanId, _disposeFallbackCustody(loanId)
            );
        }
        snap.active = false;
    }

    /// @dev #1566 S2b: the claim-time sale lives in
    ///      {FallbackCustodyFacet.retryFallbackSwap}, the one fallback-custody
    ///      host. It sells ONLY the custody row, pulled out of
    ///      `loan.borrower`'s vault with its delivery checked, never a
    ///      FallbackPending top-up. A legacy (Diamond-held) row reverts
    ///      `FallbackCustodyNotVaultHeld`. A thin self-call: the host checks
    ///      the quoted amount against the plan, sells, divides and books the
    ///      proceeds, or reverts, and its non-empty revert bytes bubble
    ///      verbatim (an empty one surfaces as `bytes4(0)`).
    function _retryFallbackSwap(
        uint256 loanId,
        uint256 collateralAmount,
        LibSwap.AdapterCall[] memory retryCalls
    ) internal {
        LibFacet.crossFacetCall(
            abi.encodeCall(
                FallbackCustodyFacet.retryFallbackSwap, (loanId, collateralAmount, retryCalls, msg.sender)
            ),
            bytes4(0)
        );
    }

    /// @dev #1566 S2b: the in-kind split distribution lives in
    ///      {FallbackCustodyFacet.disposeFallbackCustody}, the one
    ///      fallback-custody host. It moves the recorded split out of
    ///      `loan.borrower`'s vault: the treasury slice to the treasury, the
    ///      lender slice vault to vault into the stored lender's vault
    ///      (`ToLender`), and the borrower residual stays in place under the
    ///      lien. It never mutates the snapshot; the caller still clears
    ///      `snap.active` afterwards. Returns the lender slice the host
    ///      actually moved. A legacy (Diamond-held) row reverts
    ///      `FallbackCustodyNotVaultHeld`, bubbled verbatim like every other
    ///      non-empty host revert.
    function _disposeFallbackCustody(uint256 loanId) internal returns (uint256 toLenderSlice) {
        (, toLenderSlice, ) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeWithSelector(
                    FallbackCustodyFacet.disposeFallbackCustody.selector,
                    loanId
                ),
                bytes4(0)
            ),
            (uint256, uint256, uint256)
        );
    }

    // ─── Reads ────────────────────────────────────────────────────────────────
    // The claim reads (getClaimableAmount, getClaimable,
    // getBorrowerSurplusClaim, getFallbackSnapshot, getOwedAtDefault,
    // getOwedAtInternalMatch) live on {ClaimViewFacet}, split along the read /
    // write seam when this facet reached EIP-170. Same selectors, same
    // Diamond.

    /// @dev #1067 — the default/liquidation-terminal reward close run by the
    ///      claim-time FallbackPending→Defaulted force. `closeLoan` durably
    ///      closes both reward sides (borrower forfeits, lender keeps) and
    ///      re-anchors the kept lender side to its live NFT holder.
    /// @dev  The reward close routes through the `liquidationRewardClose`
    ///       SELF-HOOK (not an inline `LibInteractionRewards.closeLoan`) so the
    ///       heavy close/re-anchor body lives on {InteractionRewardsFacet}, not
    ///       inlined into this EIP-170-tight facet — the same lever
    ///       {RiskMatchLiquidationFacet} uses. It BUBBLES (#2739): a terminal
    ///       transition closes its reward entry in the same transaction or
    ///       reverts, so an unclosed entry can never read as claimable after
    ///       a forfeiting close.
    function _closeDefaultTerminalRewards(uint256 loanId) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                InteractionRewardsFacet.liquidationRewardClose.selector,
                loanId
            ),
            RewardHookCallFailed.selector
        );
    }

    // ─── #4736 — a side's collection run by another, into the holder's vault ──

    /// @notice A holder allowed, or withdrew its allowance, that anyone run
    ///         one side's collection once the loan is repaid.
    /// @param loanId The loan.
    /// @param borrowerSide True for the borrower's side, false for the lender's.
    /// @param holder The side's holder the allowance names.
    /// @param by The wallet that made the change (the holder or its manager).
    /// @param allowed True when granted, false when withdrawn.
    /// @custom:event-category state-change/claim-mutation
    event ClaimRunConsentSet(
        uint256 indexed loanId,
        bool indexed borrowerSide,
        address indexed holder,
        address by,
        bool allowed
    );

    /// @notice A side's collection was run by another under the holder's
    ///         allowance. The payout itself is the side's ordinary claim event
    ///         ({LenderFundsClaimed} / {BorrowerFundsClaimed}), paid into the
    ///         holder's own vault; the runner is paid nothing.
    /// @param loanId The loan.
    /// @param borrowerSide True for the borrower's side.
    /// @param holder The holder whose vault was paid.
    /// @param runner The wallet that ran it.
    /// @custom:event-category state-change/claim-mutation
    event ClaimRunFor(
        uint256 indexed loanId,
        bool indexed borrowerSide,
        address indexed holder,
        address runner
    );

    /// @notice The switch for collections run by others changed.
    /// @custom:event-category informational/config
    event ClaimRunEnabledSet(bool enabled);

    /// @notice No allowance in force for that side of that loan (VLT-046):
    ///         none given, lapsed, the switch off, or the loan not repaid.
    error ClaimRunNotAllowed(uint256 loanId, bool borrowerSide);
    /// @notice Collections run by others are switched off (a new allowance).
    error ClaimRunDisabled();

    /// @notice ADMIN: switch collections run by others on or off (off at
    ///         deploy). Off refuses granting and running, never a withdrawal
    ///         and never the holder's own claim.
    /// @custom:preview claimRunEnabled
    function setClaimRunEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().cfgClaimRunEnabled = enabled;
        emit ClaimRunEnabledSet(enabled);
    }

    /// @notice Whether collections run by others are on.
    function claimRunEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().cfgClaimRunEnabled;
    }

    /// @notice Allow, or withdraw the allowance, that anyone run one side's
    ///         collection once the loan is repaid. It pays exactly what the
    ///         holder's own claim pays, into the holder's own vault. Granting
    ///         needs the switch on and no pause, and is the manager of the
    ///         side's current holder's step; the allowance names that holder,
    ///         the token and its transfer count, so it lapses when the token
    ///         moves or another takes its place. Withdrawing is open at any time to the manager of the
    ///         holder it names.
    /// @param loanId The loan.
    /// @param borrowerSide True for the borrower's side.
    /// @param allowed True to grant, false to withdraw.
    /// @custom:preview getClaimRunConsent
    function setClaimRunConsent(uint256 loanId, bool borrowerSide, bool allowed) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.ClaimRunConsent storage c = s.claimRunConsent[loanId][borrowerSide];
        address holder;
        if (allowed) {
            if (!s.cfgClaimRunEnabled) revert ClaimRunDisabled();
            LibPausable.requireNotPaused();
            LibVaipakam.Loan storage loan = s.loans[loanId];
            uint256 token = borrowerSide ? loan.borrowerTokenId : loan.lenderTokenId;
            LibAuth.requirePositionManager(token);
            holder = LibPositionNFT.ownerOf(token);
            // The runs this allows are somebody else's steps, which make no
            // vault (VLT-034), so the holder's is made here.
            LibFacet.vaultOf(holder);
            c.holder = holder;
            c.transferCount = uint96(LibPositionNFT.transferCountOf(token));
            c.tokenId = token;
        } else {
            holder = c.holder;
            if (holder == address(0) || msg.sender != LibProtectedAccount.manager(holder)) {
                revert ClaimRunNotAllowed(loanId, borrowerSide);
            }
            delete s.claimRunConsent[loanId][borrowerSide];
        }
        emit ClaimRunConsentSet(loanId, borrowerSide, holder, msg.sender, allowed);
    }

    /// @notice The allowance for one side: the holder it names (0 = none)
    ///         and whether it is still in force (that holder still holds the
    ///         token and it has not moved since). A run also needs the switch
    ///         on, no pause and the loan repaid ({claimRunEnabled},
    ///         `getLoanDetails`).
    function getClaimRunConsent(uint256 loanId, bool borrowerSide)
        external
        view
        returns (address holder, bool inForce)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        holder = s.claimRunConsent[loanId][borrowerSide].holder;
        inForce = _consentInForce(s, loanId, borrowerSide);
    }

    /// @notice Anyone runs a repaid loan's side collection that its holder
    ///         allowed ({setClaimRunConsent}; VLT-036, VLT-046). It is the holder's own claim,
    ///         run for the holder's manager: the payout goes into the holder's
    ///         own vault as on every claim, and the caller names no recipient,
    ///         swap or route and is paid nothing. Uses the allowance up.
    /// @param loanId The loan.
    /// @param borrowerSide True for the borrower's side.
    /// @custom:preview getClaimRunConsent
    function runClaim(uint256 loanId, bool borrowerSide) external nonReentrant whenNotPaused {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!_consentInForce(s, loanId, borrowerSide)) revert ClaimRunNotAllowed(loanId, borrowerSide);
        address holder = s.claimRunConsent[loanId][borrowerSide].holder;
        // The step is the holder's own claim, whoever runs it.
        LibReentrancyGuard.actFor(LibProtectedAccount.manager(holder));
        _runClaim(loanId, borrowerSide, holder, msg.sender);
    }

    /// @notice #4973 — a repaid loan's side collection that `holder`'s manager
    ///         asked for in a signed message, sent by `runner`. The same claim
    ///         as {runClaim}, with the message in place of the allowance.
    /// @dev    Self-only: `SafetyStepFacet` has checked the message, that its
    ///         signer manages `holder` and that `holder` holds the position,
    ///         and holds the guard.
    function runSignedClaim(uint256 loanId, bool borrowerSide, address holder, address runner)
        external
        whenNotPaused
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        _runClaim(loanId, borrowerSide, holder, runner);
    }

    /// @dev The one body of a collection run by another. Uses up an allowance
    ///      left for the side.
    function _runClaim(uint256 loanId, bool borrowerSide, address holder, address runner) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // VLT-046: one refusal for a switch that is off, a loan not repaid
        // (a default, a liquidation and a fallback, whose claim-time match
        // pays its caller, stay the holder's own claim) and no allowance.
        if (
            !s.cfgClaimRunEnabled
            || s.loans[loanId].status != LibVaipakam.LoanStatus.Repaid
            || s.fallbackSnapshot[loanId].active
        ) revert ClaimRunNotAllowed(loanId, borrowerSide);
        delete s.claimRunConsent[loanId][borrowerSide];
        // PLT-060: the runner and the holder are each screened; the claim
        // screens the holder's manager it runs for.
        LibVaipakam._assertNotSanctioned(runner);
        LibVaipakam._assertNotSanctioned(holder);
        address claimant = LibProtectedAccount.manager(holder);
        if (borrowerSide) _claimAsBorrowerImpl(loanId, claimant);
        else _claimAsLenderImpl(loanId, 0, new LibSwap.AdapterCall[](0), claimant);
        emit ClaimRunFor(loanId, borrowerSide, holder, runner);
    }

    function _consentInForce(LibVaipakam.Storage storage s, uint256 loanId, bool borrowerSide)
        private
        view
        returns (bool)
    {
        LibVaipakam.ClaimRunConsent storage c = s.claimRunConsent[loanId][borrowerSide];
        if (c.holder == address(0)) return false;
        LibVaipakam.Loan storage loan = s.loans[loanId];
        uint256 token = borrowerSide ? loan.borrowerTokenId : loan.lenderTokenId;
        return token == c.tokenId && LibPositionNFT.holderOrZero(token) == c.holder
            && LibPositionNFT.transferCountOf(token) == c.transferCount;
    }
}
