// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibSettingsLoosening} from "../libraries/LibSettingsLoosening.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibTxOpened} from "../libraries/LibTxOpened.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {StandingInstructionFacet} from "./StandingInstructionFacet.sol";
import {ExitInstructionFacet} from "./ExitInstructionFacet.sol";

/**
 * @title BorrowingFacet — a borrower's loans on one pair, as one record (Borrowing A).
 * @notice A borrowing is a record over one owner's loans on one lending and
 *         collateral pair (`BorrowingDesign.md` §3–§4). It holds no debt,
 *         collateral, lien or health factor: each loan stays whole, keeps its
 *         own collateral and liquidation, and nothing cross-defaults. What the
 *         borrowing carries is the owner's settings (the standing
 *         instructions, the exit instruction, the extension limits) and the
 *         two reserves those settings spend, so one setting covers every loan
 *         that counts in it.
 *
 *         A borrowing opens at first use, never on an ordinary accept or
 *         match: the instant borrow, a holder's first funding or setting
 *         call, or {openBorrowing}. Here the owner also:
 *         - gathers another loan of theirs on the pair into it ({gather}).
 *           The borrowing's settings must be able to run on the loan. On a
 *           protected account a gather that loosens anything for that loan
 *           (a sale instruction, or higher renewal limits) waits the
 *           account's delay ({completeGather}, {cancelGather});
 *         - separates a loan out of it ({separate}), immediately.
 *
 *         A loan stops counting by itself when it closes or its borrower token
 *         moves; the stored list drops it at the next {prune}, which anyone
 *         may run.
 * @dev    Membership is written only through `LibBorrowing`, the one rule.
 */
contract BorrowingFacet is DiamondAccessControl, DiamondReentrancyGuard {
    // ─── Types ───────────────────────────────────────────────────────

    /// @notice One borrowing as stored, with the loans that count in it now.
    struct BorrowingView {
        address owner;
        address lendingAsset;
        address collateralAsset;
        uint64 settingsVersion;
        LibVaipakam.BorrowerInstructions instructions;
        LibVaipakam.ExitSettings exitLive;
        LibVaipakam.ExitSettings exitPending;
        uint64 exitPendingAt;
        LibVaipakam.BorrowerExtendLimits extendCaps;
        uint256[] storedLoans;
        uint256[] countedLoans;
        LibVaipakam.BorrowerExtendLimits extendCapsPending;
        uint64 extendCapsPendingAt;
    }

    /// @notice A gather of one loan that waits out a protected delay.
    struct PendingGather {
        uint256 borrowingId;
        uint64 effectiveAt;
        bool tokenUnmoved;
    }

    // ─── Events ──────────────────────────────────────────────────────

    /// @notice `loanId` will join `borrowingId` from `effectiveAt`, when its
    ///         owner completes the gather (the owner's protected delay).
    /// @custom:event-category state-change/loan-mutation
    event BorrowingGatherQueued(
        uint256 indexed borrowingId, uint256 indexed loanId, address setBy, uint64 effectiveAt
    );

    /// @notice The owner took `loanId` out of `borrowingId`.
    /// @custom:event-category state-change/loan-mutation
    event BorrowingLoanSeparated(uint256 indexed borrowingId, uint256 indexed loanId, address by);

    /// @notice The governed cap on a borrowing's list changed (0 = default).
    /// @custom:event-category informational/config
    event BorrowingConfigSet(uint8 maxLoans);

    // ─── Errors ──────────────────────────────────────────────────────

    error BorrowingConfigInvalid(uint8 maxLoans);
    error GatherNotPending(uint256 loanId);
    error GatherNotDue(uint256 loanId, uint64 effectiveAt);
    error GatherTokenMoved(uint256 loanId);
    error LoanNotInBorrowing(uint256 loanId);
    /// @notice #4786 — this transaction opened no loan for `holder`.
    error GroupNothingOpened(address holder);
    /// @notice #4786 — this transaction opened `count` borrowings for
    ///         `holder`, so which one the loans join is not one answer.
    error GroupManyBorrowingsOpened(address holder, uint256 count);
    /// @notice #4786 — `loanId`, opened in this transaction, already counts
    ///         in `borrowingId`, which an earlier transaction opened.
    error GroupLoanInEarlierBorrowing(uint256 loanId, uint256 borrowingId);
    /// @notice #4786 — `loanId` is not on the pair of the first loan the
    ///         transaction opened for the holder.
    error GroupPairMismatch(uint256 loanId);
    /// @notice #4786 — `loanId`'s borrower position is no longer `holder`'s.
    error GroupLoanNotHolders(uint256 loanId, address holder);
    /// @notice #4786 — joining `loanId` would loosen a setting for it on a
    ///         protected account, which waits the account's delay; this step
    ///         refuses rather than queues (use {gather}).
    error GroupWouldWait(uint256 loanId);

    // ─── The owner's calls ───────────────────────────────────────────

    /// @notice Open a borrowing for `loanId`, which must count in none, owned
    ///         by its borrower-position holder. The caller manages that
    ///         holder.
    /// @return b The borrowing opened.
    function openBorrowing(uint256 loanId) external nonReentrant returns (uint256 b) {
        LibPausable.requireNotPaused();
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.openFor(s, loanId);
        LibBorrowing.requireOwnerManager(s, b);
    }

    /// @notice Self-only: open the borrowing a settings call needs for
    ///         `loanId` at first use (`LibBorrowing.resolveOrOpen`), owned by
    ///         its current borrower-position holder. The settings facet that
    ///         calls it checks who may act and holds the guard; a refusal
    ///         there undoes the opening too.
    function openBorrowingFor(uint256 loanId) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibBorrowing.openFor(LibVaipakam.storageSlot(), loanId);
    }

    /// @notice Gather `loanId` (the owner's, on the borrowing's pair) into
    ///         `borrowingId`. The borrowing's settings must be able to run on
    ///         it. Immediate, unless the owner is a protected account and the
    ///         gather loosens anything for this loan that a direct change
    ///         would wait for (a sale instruction switched on, sooner or at a
    ///         worse price; renewal limits switched on or a higher highest
    ///         rate), compared with the settings the loan has now: then it
    ///         waits the account's delay and joins on {completeGather}. A
    ///         gather that only tightens is immediate. While the owner's
    ///         account is locked or recovered, a loan joins only a borrowing
    ///         that carries no instruction, and none leaves the borrowing it
    ///         counts in for another (VLT-426).
    /// @dev    A loan counting in another borrowing leaves it on joining
    ///         (that borrowing's reserves stay where they are).
    function gather(uint256 borrowingId, uint256 loanId) external nonReentrant {
        LibPausable.requireNotPaused();
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, borrowingId);
        LibBorrowing.requireEligible(s, borrowingId, loanId);
        _requireCarriable(borrowingId, loanId);
        // While a lock holds the owner's settings, no loan comes under an
        // instruction it does not have now (VLT-422). A borrowing that
        // carries none still takes it.
        if (LibSettingsLoosening.carriesAny(br)) LibProtectedAccount.requireRaiseOpen(br.owner);
        // Nor does a loan leave the borrowing whose reserve pays it.
        uint256 from = LibBorrowing.current(s, loanId);
        if (from != 0 && from != borrowingId) LibBorrowing.requireReserveReleasable(s, from);
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(br.owner);
        uint32 delay = LibProtectedAccount.governs(c) ? c.delay : 0;
        // The loan comes under this borrowing's settings, so the gather is
        // checked as the change it is for that loan: against the settings
        // it has now (its current borrowing's, or none), one rule with the
        // direct change (`LibSettingsLoosening`).
        if (delay != 0 && LibSettingsLoosening.gatherLoosens(s, from, borrowingId)) {
            // A lock cancels every gather that waits (`ProtectedAccountFacet`).
            uint64 at = uint64(block.timestamp + delay);
            LibBorrowing.queueGather(s, borrowingId, loanId, at);
            emit BorrowingGatherQueued(borrowingId, loanId, msg.sender, at);
            return;
        }
        LibBorrowing.add(s, borrowingId, loanId);
    }

    /// @notice #4786 (VLT-169) — put the loans this transaction opened for
    ///         `holder` into one borrowing, in this transaction: the
    ///         borrowing this transaction opened for `holder` when there is
    ///         exactly one, else a fresh borrowing with default settings and
    ///         no reserve. Never a borrowing an earlier transaction opened,
    ///         and nothing is copied from one. The caller manages `holder`.
    ///         Each loan joins with the existing `BorrowingLoanAdded`; no
    ///         value moves. Meant as the last item of the borrower's own
    ///         `multicall`, after the accepts and fills it groups.
    /// @dev    Refuses by name, moving nothing, when the transaction opened
    ///         no loan for `holder` or more than one borrowing, a loan sits in
    ///         an earlier borrowing, the loans are not on one pair, a loan's
    ///         position left `holder`, a join would wait a protected delay or
    ///         the borrowing would pass its most loans.
    /// @param holder The borrower-position holder the loans opened for.
    /// @return b The borrowing the loans are in.
    function groupOpenedLoans(address holder) external nonReentrant returns (uint256 b) {
        LibPausable.requireNotPaused();
        LibVaipakam._assertNotSanctioned(msg.sender);
        if (msg.sender != LibProtectedAccount.manager(holder)) {
            revert LibProtectedAccount.NotAccountManager(holder, msg.sender);
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256[] memory loans = LibTxOpened.loans(holder);
        if (loans.length == 0) revert GroupNothingOpened(holder);
        uint256[] memory opened = LibTxOpened.borrowings(holder);
        if (opened.length > 1) revert GroupManyBorrowingsOpened(holder, opened.length);

        LibVaipakam.Loan storage first = s.loans[loans[0]];
        address lend = first.principalAsset;
        address coll = LibLoanCollateral.pairKeyAsset(first);
        uint256 target = opened.length == 1 ? opened[0] : 0;
        for (uint256 i; i < loans.length; ++i) {
            uint256 loanId = loans[i];
            LibVaipakam.Loan storage loan = s.loans[loanId];
            if (loan.principalAsset != lend || LibLoanCollateral.pairKeyAsset(loan) != coll) {
                revert GroupPairMismatch(loanId);
            }
            if (LibPositionNFT.holderOrZero(loan.borrowerTokenId) != holder) revert GroupLoanNotHolders(loanId, holder);
            uint256 cur = LibBorrowing.current(s, loanId);
            if (cur != 0 && cur != target) revert GroupLoanInEarlierBorrowing(loanId, cur);
        }

        b = target;
        if (b == 0) b = LibBorrowing.open(s, holder, lend, coll);
        // The gather's rule (VLT-422): while a lock holds the owner's
        // settings, no loan comes under an instruction it does not have now.
        if (LibSettingsLoosening.carriesAny(s.borrowings[b])) LibProtectedAccount.requireRaiseOpen(holder);
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(holder);
        bool governed = LibProtectedAccount.governs(c);
        for (uint256 i; i < loans.length; ++i) {
            uint256 loanId = loans[i];
            if (LibBorrowing.current(s, loanId) == b) continue;
            // A borrowing this transaction opened may already carry settings
            // set in it: the gather rule's own checks apply to each joiner.
            if (governed && LibSettingsLoosening.gatherLoosens(s, 0, b)) revert GroupWouldWait(loanId);
            _requireCarriable(b, loanId);
            LibBorrowing.add(s, b, loanId);
        }
    }

    /// @notice Complete a waiting gather once its delay has passed. The
    ///         loan's borrower token must not have moved since, the owner's
    ///         vault must not be locked, and the borrowing's settings must
    ///         still be able to run on it.
    function completeGather(uint256 loanId) external nonReentrant {
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BorrowingEntry storage e = s.borrowingEntry[loanId];
        uint256 b = e.pendingTo;
        if (b == 0) revert GatherNotPending(loanId);
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, b);
        // Belt and braces: the lock's own application cancels every waiting
        // gather in the locking transaction, so none should remain here.
        LibProtectedAccount.requireRaiseOpen(br.owner);
        if (block.timestamp < e.pendingAt) revert GatherNotDue(loanId, e.pendingAt);
        if (uint64(LibPositionNFT.transferCountOf(s.loans[loanId].borrowerTokenId)) != e.pendingTransferCount) {
            revert GatherTokenMoved(loanId);
        }
        LibBorrowing.requireEligible(s, b, loanId);
        _requireCarriable(b, loanId);
        LibBorrowing.add(s, b, loanId);
    }

    /// @notice Cancel a waiting gather of `loanId`. The caller manages the
    ///         target borrowing's owner.
    function cancelGather(uint256 loanId) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 b = s.borrowingEntry[loanId].pendingTo;
        if (b == 0) revert GatherNotPending(loanId);
        LibBorrowing.requireOwnerManager(s, b);
        LibBorrowing.clearGather(s, loanId);
        emit LibBorrowing.BorrowingGatherCancelled(b, loanId, msg.sender);
    }

    /// @notice Take `loanId` out of the borrowing it counts in. Immediate:
    ///         from then on none of the borrowing's settings act on it. The
    ///         caller manages the borrowing's owner. Refused while the owner's
    ///         account is locked or recovered: the borrowing's reserve goes on
    ///         paying the loan (VLT-426).
    function separate(uint256 loanId) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 b = LibBorrowing.current(s, loanId);
        if (b == 0) revert LoanNotInBorrowing(loanId);
        LibBorrowing.requireOwnerManager(s, b);
        LibBorrowing.requireReserveReleasable(s, b);
        LibBorrowing.separate(s, b, loanId);
        emit BorrowingLoanSeparated(b, loanId, msg.sender);
    }

    // ─── Permissionless upkeep ───────────────────────────────────────

    /// @notice Drop from `borrowingId`'s stored list every loan that no
    ///         longer counts in it (closed, its token moved, or added
    ///         elsewhere). Changes no loan and no setting; anyone may run it.
    function prune(uint256 borrowingId) external nonReentrant {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibBorrowing.requireExists(s, borrowingId);
        LibBorrowing.prune(s, borrowingId);
    }

    // ─── Governance ──────────────────────────────────────────────────

    /// @notice Set the cap on a borrowing's stored list (0 = the default, 8;
    ///         else 1 to 16). Lowering it refuses new entries and never cuts
    ///         a list.
    function setBorrowingConfig(uint8 maxLoans) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (
            maxLoans != 0
                && (maxLoans < LibVaipakam.BORROWING_MAX_LOANS_MIN || maxLoans > LibVaipakam.BORROWING_MAX_LOANS_MAX)
        ) revert BorrowingConfigInvalid(maxLoans);
        LibVaipakam.storageSlot().borrowingCfg.maxLoans = maxLoans;
        emit BorrowingConfigSet(maxLoans);
    }

    // ─── Views ───────────────────────────────────────────────────────

    /// @notice The cap on a borrowing's list in force, and its bounds.
    function getBorrowingConfig() external view returns (uint256 maxLoans, uint256 minBound, uint256 maxBound) {
        maxLoans = LibBorrowing.cap(LibVaipakam.storageSlot());
        minBound = LibVaipakam.BORROWING_MAX_LOANS_MIN;
        maxBound = LibVaipakam.BORROWING_MAX_LOANS_MAX;
    }

    /// @notice One borrowing as stored, with the loans that count in it now.
    function getBorrowing(uint256 borrowingId) external view returns (BorrowingView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        v.owner = br.owner;
        v.lendingAsset = br.lendingAsset;
        v.collateralAsset = br.collateralAsset;
        v.settingsVersion = br.settingsVersion;
        v.instructions = br.instructions;
        v.exitLive = br.exitLive;
        v.exitPending = br.exitPending;
        v.exitPendingAt = br.exitPendingAt;
        v.extendCaps = br.extendCaps;
        v.storedLoans = br.loans;
        v.countedLoans = LibBorrowing.countedLoans(s, borrowingId);
        v.extendCapsPending = br.extendCapsPending;
        v.extendCapsPendingAt = br.extendCapsPendingAt;
    }

    /// @notice The loans that count in `borrowingId` now.
    function getBorrowingLoans(uint256 borrowingId) external view returns (uint256[] memory) {
        return LibBorrowing.countedLoans(LibVaipakam.storageSlot(), borrowingId);
    }

    /// @notice The borrowing `loanId` counts in now (0 = none).
    function borrowingOf(uint256 loanId) external view returns (uint256) {
        return LibBorrowing.current(LibVaipakam.storageSlot(), loanId);
    }

    /// @notice Why `loanId` does not count in `borrowingId` (0 = it counts;
    ///         else `LibBorrowing.DROP_*`: 1 closed, 2 its token moved,
    ///         3 it was added elsewhere or never here).
    function borrowingDropReason(uint256 borrowingId, uint256 loanId) external view returns (uint8) {
        return LibBorrowing.dropReason(LibVaipakam.storageSlot(), borrowingId, loanId);
    }

    /// @notice A waiting gather of `loanId` (borrowingId 0 = none).
    function getPendingGather(uint256 loanId) external view returns (PendingGather memory g) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.BorrowingEntry storage e = s.borrowingEntry[loanId];
        g.borrowingId = e.pendingTo;
        g.effectiveAt = e.pendingAt;
        g.tokenUnmoved = e.pendingTo != 0
            && uint64(LibPositionNFT.transferCountOf(s.loans[loanId].borrowerTokenId)) == e.pendingTransferCount;
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev The gather rule: every setting the borrowing carries must be
    ///      able to run on the loan (each setting's own check).
    function _requireCarriable(uint256 b, uint256 loanId) private view {
        LibFacet.crossFacetStaticCall(
            abi.encodeCall(StandingInstructionFacet.requireInstructionsCarriable, (b, loanId)), bytes4(0)
        );
        LibFacet.crossFacetStaticCall(abi.encodeCall(ExitInstructionFacet.requireExitCarriable, (b, loanId)), bytes4(0));
    }
}
