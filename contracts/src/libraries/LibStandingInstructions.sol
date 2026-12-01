// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibBorrowing} from "./LibBorrowing.sol";
import {LibPausable} from "./LibPausable.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibRefinanceRequest} from "./LibRefinanceRequest.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/**
 * @title LibStandingInstructions — the one-plan rule for a loan's due date (#3681).
 * @notice A loan's due date has at most one plan set by its borrower-position
 *         holder: the "repay at the due date" standing instruction, OR the
 *         automatic-extension / automatic-refinance limits. Whichever is set
 *         second is refused until the first is cleared. Each side asks this
 *         library about the other, so the rule is written once.
 * @dev    A setting counts only while the wallet that set it still holds the
 *         borrower position, matching the staleness fence the extension and
 *         refinance limits already apply on read.
 */
library LibStandingInstructions {
    using EnumerableSet for EnumerableSet.UintSet;

    // ─── The exit instruction's waiting change: events ───────────────

    /// @notice A waiting exit-instruction change of `borrowingId` was
    ///         written as the live settings (its protected delay had ended
    ///         and the owner's vault was not locked). It counts from its due
    ///         time; this marks when the record caught up.
    /// @custom:event-category state-change/loan-mutation
    event ExitInstructionChangeApplied(
        uint256 indexed borrowingId, address indexed owner, LibVaipakam.ExitSettings settings, uint64 settingsVersion
    );

    /// @notice A waiting exit-instruction change of `borrowingId` was
    ///         cancelled by a lock or a replacement of `owner`'s protected
    ///         vault (`by` = the Diamond), whether or not its delay had
    ///         ended. The live settings stay as they were.
    /// @custom:event-category state-change/loan-mutation
    event ExitInstructionChangeCancelled(
        uint256 indexed borrowingId, address indexed owner, address by, uint64 settingsVersion
    );
    // ─── The renewal limits' waiting change: events ──────────────────

    /// @notice A raise of `borrowingId`'s renewal limits (switching them on,
    ///         or a higher highest rate) waits the owner's protected delay
    ///         until `effectiveAt`. The limits in force stay as they were
    ///         meanwhile.
    /// @custom:event-category state-change/consent
    event AutoExtendBorrowerCapsChangeQueued(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        LibVaipakam.BorrowerExtendLimits limits,
        uint64 effectiveAt,
        uint64 settingsVersion
    );

    /// @notice A waiting raise of `borrowingId`'s renewal limits was written
    ///         as the live limits (its delay had ended and the owner's vault
    ///         was not locked). It counts from its due time; this marks when
    ///         the record caught up.
    /// @custom:event-category state-change/consent
    event AutoExtendBorrowerCapsChangeApplied(
        uint256 indexed borrowingId, address indexed owner, LibVaipakam.BorrowerExtendLimits limits, uint64 settingsVersion
    );

    /// @notice A waiting raise of `borrowingId`'s renewal limits was
    ///         cancelled by a lock or a replacement of `owner`'s protected
    ///         vault (`by` = the Diamond), whether or not its delay had
    ///         ended. The live limits stay as they were.
    /// @custom:event-category state-change/consent
    event AutoExtendBorrowerCapsChangeCancelled(
        uint256 indexed borrowingId, address indexed owner, address by, uint64 settingsVersion
    );

    // ─── The instruction numbers ─────────────────────────────────────
    // As `StandingInstructionSkipped` reports them (the exit instruction,
    // `ExitInstructionFacet`, is 4).

    uint8 internal constant INSTRUCTION_TOP_UP = 1;
    uint8 internal constant INSTRUCTION_PAY_INTEREST = 2;
    uint8 internal constant INSTRUCTION_REPAY_AT_DUE = 3;

    // ─── The skip reasons every standing instruction reports ─────────
    // One list for the four instructions (#3681, #3752), so a reader of
    // `StandingInstructionSkipped` decodes `reason` the same whichever
    // facet emitted it.

    /// @notice The position is no longer held by the instruction's owner.
    uint8 internal constant SKIP_HOLDER_CHANGED = 1;
    /// @notice The reserve the instruction spends is empty.
    uint8 internal constant SKIP_RESERVE_EMPTY = 2;
    /// @notice The payment reserve is short of the full repayment.
    uint8 internal constant SKIP_RESERVE_SHORT = 3;
    /// @notice A preclose offset, a sale listing, a refinance request or a
    ///         swap-to-repay order is live on the loan.
    uint8 internal constant SKIP_LOAN_BUSY = 4;
    /// @notice The price or health factor could not be read.
    uint8 internal constant SKIP_PRICE_UNAVAILABLE = 5;
    /// @notice The platform is paused (#3887: a per-asset pause is not a
    ///         skip for any standing instruction).
    uint8 internal constant SKIP_PAUSED = 6;
    /// @notice The owner's protected account is locked or was replaced.
    uint8 internal constant SKIP_ACCOUNT_LOCKED = 7;
    /// @notice The position moved and has not been consolidated into the new
    ///         holder's vault.
    uint8 internal constant SKIP_NOT_CONSOLIDATED = 8;
    /// @notice The payment's one attempt reverted, so nothing moved.
    uint8 internal constant SKIP_LEG_REFUSED = 9;
    /// @notice The reserve's owner is sanctions-flagged (the top-up only).
    uint8 internal constant SKIP_SANCTIONED = 10;
    /// @notice #3752 — the pair has moved past the calm bound against one of
    ///         the last two hourly checkpoints, and the holder kept the
    ///         calm-market wait.
    uint8 internal constant SKIP_NOT_CALM = 11;
    /// @notice #3752 — an hourly checkpoint the calm test needs is missing,
    ///         and the holder kept the calm-market wait.
    uint8 internal constant SKIP_NO_CHECKPOINT = 12;
    /// @notice #3752 — even the whole collateral, at the holder's tolerance,
    ///         cannot reach what the instruction must reach (the whole debt,
    ///         or the reduction's target).
    uint8 internal constant SKIP_CANNOT_COVER = 13;
    /// @notice #3752 — the holder's collateral top-up could run now and
    ///         would lift the health factor to the exit level, so it acts
    ///         first.
    uint8 internal constant SKIP_TOP_UP_FIRST = 14;

    /// @notice The governed least gap between two health-factor settings
    ///         (the top-up's trigger and target; the exit's level and the
    ///         top-up's trigger; the exit's level and a reduction's target).
    function cfgMargin(LibVaipakam.Storage storage s) internal view returns (uint64 v) {
        v = s.standingInstructionCfg.minMarginHf;
        if (v == 0) v = LibVaipakam.STANDING_MIN_MARGIN_HF_DEFAULT;
    }

    /// @notice The governed highest target health factor (the top-up's, and
    ///         a reduction's).
    function cfgTargetMax(LibVaipakam.Storage storage s) internal view returns (uint64 v) {
        v = s.standingInstructionCfg.targetMaxHf;
        if (v == 0) v = LibVaipakam.STANDING_TARGET_MAX_HF_DEFAULT;
    }

    /// @notice The governed least interval between two top-ups, and between
    ///         two reductions.
    function cfgInterval(LibVaipakam.Storage storage s) internal view returns (uint256 v) {
        v = s.standingInstructionCfg.topUpIntervalSeconds;
        if (v == 0) v = LibVaipakam.STANDING_TOPUP_INTERVAL_DEFAULT;
    }

    /// @notice #3752 — the order of the two health-factor instructions: a
    ///         loan carrying the collateral top-up (trigger `trigger`) and the
    ///         exit instruction (level `level`, and the level of a change
    ///         still waiting) for one holder needs `level + margin <= trigger`,
    ///         so the top-up, which keeps the position, acts first. Either
    ///         setter asks this rule of the other; 0 means "not set".
    function requireExitBelowTopUp(uint64 level, uint64 trigger, uint64 margin) internal pure {
        if (level == 0 || trigger == 0) return;
        if (uint256(level) + margin > trigger) revert IVaipakamErrors.ExitLevelNotBelowTopUp(level, trigger);
    }

    /// @notice The highest exit level the borrowing carries, live or
    ///         waiting (0 when none), for {requireExitBelowTopUp}.
    function exitLevelOf(LibVaipakam.Borrowing storage br) internal view returns (uint64 level) {
        if (br.exitLive.form != LibVaipakam.EXIT_FORM_NONE) level = br.exitLive.levelHf;
        if (br.exitPendingAt != 0 && br.exitPending.levelHf > level) level = br.exitPending.levelHf;
    }

    /// @notice The skip reasons every instruction shares (StandingInstructions
    ///         design §4.4), in order; 0 when none applies.
    function commonSkip(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.Loan storage loan,
        address holder
    ) internal view returns (uint8) {
        if (LibPositionNFT.ownerOf(loan.borrowerTokenId) != holder) return SKIP_HOLDER_CHANGED;
        // #3887 — only the protocol-wide pause skips: every instruction this
        // rule serves tops up collateral or pays the loan down, which the
        // per-asset pause leaves open.
        if (LibPausable.paused()) return SKIP_PAUSED;
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(holder);
        if (c.locked || c.retired) return SKIP_ACCOUNT_LOCKED;
        if (
            s.loanToOffsetOfferId[loanId] != 0 ||
            s.prepayListingOrderHash[loanId] != bytes32(0) ||
            s.intentCommits[loanId].orderHash != bytes32(0) ||
            LibRefinanceRequest.live(loanId) != 0
        ) return SKIP_LOAN_BUSY;
        return 0;
    }

    /// @dev Transient slots binding the next self-called repayment of one
    ///      loan to one holder's payment reserve (#3681).
    bytes32 private constant REPAY_LOAN_SLOT = keccak256("vaipakam.standingInstructions.reserveRepay.loan");
    bytes32 private constant REPAY_HOLDER_SLOT = keccak256("vaipakam.standingInstructions.reserveRepay.holder");

    /// @notice Bind the next self-called `RepayFacet.repayLoan(loanId)` in
    ///         this transaction to `holder`'s payment reserve as payer.
    /// @dev    `StandingInstructionFacet.runDueRepayment` binds, self-calls
    ///         the ordinary repayment, and the repayment consumes the binding
    ///         with {takeReserveRepayer}. One entry point and one body for
    ///         both payers: a second external entry into the repayment body
    ///         compiled the body twice and put RepayFacet over EIP-170.
    function bindReserveRepayer(uint256 loanId, address holder) internal {
        bytes32 a = REPAY_LOAN_SLOT;
        bytes32 b = REPAY_HOLDER_SLOT;
        assembly {
            tstore(a, loanId)
            tstore(b, holder)
        }
    }

    /// @notice The holder bound to repay `loanId` from its reserve, or zero
    ///         (the caller pays from its wallet). Clears the binding.
    function takeReserveRepayer(uint256 loanId) internal returns (address holder) {
        bytes32 a = REPAY_LOAN_SLOT;
        bytes32 b = REPAY_HOLDER_SLOT;
        uint256 bound;
        assembly {
            bound := tload(a)
        }
        if (bound != loanId) return address(0);
        assembly {
            holder := tload(b)
            tstore(a, 0)
            tstore(b, 0)
        }
    }

    /// @notice True when the "repay at the due date" instruction of the
    ///         borrowing `loan` counts in stands.
    function repayAtDueLive(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool)
    {
        uint256 b = LibBorrowing.current(s, loan.id);
        return b != 0 && s.borrowings[b].instructions.repayAtDue;
    }

    /// @notice True when the holder's automatic-refinance limits stand on
    ///         `loan` (refinance caps stay per loan, Borrowing A ruling 2).
    function refinancePlanLive(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool)
    {
        LibVaipakam.AutoRefinanceCaps storage ref = s.autoRefinanceCaps[loan.id];
        return ref.enabled && ref.setter == LibPositionNFT.ownerOf(loan.borrowerTokenId);
    }

    /// @notice True when an automatic-extension limit (the borrowing's) or
    ///         an automatic-refinance limit (the loan's) stands on `loan`.
    function autoDueDatePlanLive(LibVaipakam.Storage storage s, LibVaipakam.Loan storage loan)
        internal
        view
        returns (bool)
    {
        uint256 b = LibBorrowing.current(s, loan.id);
        if (b != 0 && extendCapsInForce(s.borrowings[b]).enabled) return true;
        return refinancePlanLive(s, loan);
    }

    // ─── The exit instruction's waiting change ───────────────────────

    /// @notice Record a change of `b`'s exit instruction that waits until
    ///         `at` (the owner's protected delay). Refused while the owner's
    ///         vault is locked: a lock holds the settings where they are.
    function queueExitChange(
        LibVaipakam.Storage storage s,
        uint256 b,
        LibVaipakam.Borrowing storage br,
        LibVaipakam.ExitSettings memory next,
        uint64 at
    ) internal {
        if (LibProtectedAccount.core(br.owner).locked) revert LibProtectedAccount.ProtectedVaultLocked(br.owner);
        _listPending(s, b, br.owner);
        br.exitPending = next;
        br.exitPendingAt = at;
    }

    /// @notice Drop `b`'s waiting exit change, if any (no event: the caller
    ///         states what replaced it).
    function dropExitChange(LibVaipakam.Storage storage s, uint256 b, LibVaipakam.Borrowing storage br) internal {
        delete br.exitPending;
        br.exitPendingAt = 0;
        if (br.extendCapsPendingAt == 0) s.pendingExitChangesOf[br.owner].remove(b);
    }

    /// @notice Applies a waiting exit change whose time has come (the
    ///         protected delay ended): it becomes the live settings. Never
    ///         while the owner's vault is locked (a lock cancels every
    ///         waiting change, {cancelExitChangesOnLock}).
    function promoteExit(LibVaipakam.Storage storage s, uint256 b, LibVaipakam.Borrowing storage br) internal {
        if (br.exitPendingAt == 0 || block.timestamp < br.exitPendingAt) return;
        if (LibProtectedAccount.core(br.owner).locked) return;
        _applyExitChange(s, b, br);
    }

    /// @notice The exit settings in force now: a waiting change whose time
    ///         has come counts, unless the owner's vault is locked.
    function exitInForce(LibVaipakam.Borrowing storage br) internal view returns (LibVaipakam.ExitSettings memory) {
        if (
            br.exitPendingAt != 0 && block.timestamp >= br.exitPendingAt
                && !LibProtectedAccount.core(br.owner).locked
        ) return br.exitPending;
        return br.exitLive;
    }

    /// @notice A lock or a replacement of `account`'s protected vault, in
    ///         the transaction that takes it: every waiting exit change and
    ///         every waiting raise of the renewal limits is
    ///         cancelled, whether or not its delay has ended, unless it was
    ///         already applied. A lock ends any change that waited but did
    ///         not apply; the live settings stay, and an unlock revives
    ///         nothing. Bounded by `LibBorrowing.MAX_PENDING_PER_OWNER`.
    function cancelExitChangesOnLock(LibVaipakam.Storage storage s, address account, address by) internal {
        EnumerableSet.UintSet storage set = s.pendingExitChangesOf[account];
        while (set.length() != 0) {
            uint256 b = set.at(set.length() - 1);
            LibVaipakam.Borrowing storage br = s.borrowings[b];
            if (br.exitPendingAt != 0) {
                dropExitChange(s, b, br);
                emit ExitInstructionChangeCancelled(b, account, by, LibBorrowing.bumpVersion(br));
            }
            if (br.extendCapsPendingAt != 0) {
                dropExtendChange(s, b, br);
                emit AutoExtendBorrowerCapsChangeCancelled(b, account, by, LibBorrowing.bumpVersion(br));
            }
            // A listing with neither (none is written so) still leaves.
            set.remove(b);
        }
    }

    function _applyExitChange(LibVaipakam.Storage storage s, uint256 b, LibVaipakam.Borrowing storage br) private {
        br.exitLive = br.exitPending;
        dropExitChange(s, b, br);
        emit ExitInstructionChangeApplied(b, br.owner, br.exitLive, br.settingsVersion);
    }

    // ─── The renewal limits' waiting change ──────────────────────────
    // The borrower's renewal limits follow the exit instruction's rule
    // (`ExitBeforeLiquidationDesign.md` 4.1, `DueDatePlanDesign.md`): on a
    // protected account a raise (switching them on, or a higher highest
    // rate, `LibSettingsLoosening.extendLoosens`) waits the delay, and a
    // lock cancels it. A change that only lowers them is immediate.

    /// @notice Record a raise of `b`'s renewal limits that waits until `at`.
    ///         Refused while the owner's vault is locked.
    function queueExtendChange(
        LibVaipakam.Storage storage s,
        uint256 b,
        LibVaipakam.Borrowing storage br,
        LibVaipakam.BorrowerExtendLimits memory next,
        uint64 at
    ) internal {
        if (LibProtectedAccount.core(br.owner).locked) revert LibProtectedAccount.ProtectedVaultLocked(br.owner);
        _listPending(s, b, br.owner);
        br.extendCapsPending = next;
        br.extendCapsPendingAt = at;
    }

    /// @notice Drop `b`'s waiting raise of the renewal limits, if any (no
    ///         event: the caller states what replaced it).
    function dropExtendChange(LibVaipakam.Storage storage s, uint256 b, LibVaipakam.Borrowing storage br) internal {
        delete br.extendCapsPending;
        br.extendCapsPendingAt = 0;
        if (br.exitPendingAt == 0) s.pendingExitChangesOf[br.owner].remove(b);
    }

    /// @notice Applies a waiting raise whose time has come: it becomes the
    ///         live limits. Never while the owner's vault is locked.
    function promoteExtend(LibVaipakam.Storage storage s, uint256 b, LibVaipakam.Borrowing storage br) internal {
        if (br.extendCapsPendingAt == 0 || block.timestamp < br.extendCapsPendingAt) return;
        if (LibProtectedAccount.core(br.owner).locked) return;
        br.extendCaps = br.extendCapsPending;
        dropExtendChange(s, b, br);
        emit AutoExtendBorrowerCapsChangeApplied(b, br.owner, br.extendCaps, br.settingsVersion);
    }

    /// @notice The renewal limits in force now: a waiting raise whose time
    ///         has come counts, unless the owner's vault is locked. Every
    ///         reader of a borrowing's limits reads them here.
    function extendCapsInForce(LibVaipakam.Borrowing storage br)
        internal
        view
        returns (LibVaipakam.BorrowerExtendLimits memory)
    {
        if (
            br.extendCapsPendingAt != 0 && block.timestamp >= br.extendCapsPendingAt
                && !LibProtectedAccount.core(br.owner).locked
        ) return br.extendCapsPending;
        return br.extendCaps;
    }

    /// @dev List `b` among `owner`'s borrowings with a waiting change.
    function _listPending(LibVaipakam.Storage storage s, uint256 b, address owner) private {
        EnumerableSet.UintSet storage set = s.pendingExitChangesOf[owner];
        if (!set.contains(b)) {
            if (set.length() >= LibBorrowing.MAX_PENDING_PER_OWNER) {
                revert LibBorrowing.TooManyPendingChanges(owner, LibBorrowing.MAX_PENDING_PER_OWNER);
            }
            set.add(b);
        }
    }
}
