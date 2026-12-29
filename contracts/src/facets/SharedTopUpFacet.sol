// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibPairCalm} from "../libraries/LibPairCalm.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibGasRefusal} from "../libraries/LibGasRefusal.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {StandingInstructionFacet} from "./StandingInstructionFacet.sol";
import {PartialWithdrawalFacet} from "./PartialWithdrawalFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {StandingInstructionPlanFacet} from "./StandingInstructionPlanFacet.sol";

/**
 * @title SharedTopUpFacet — a borrowing's shared top-up (#4534 steps 1-2, VLT-159).
 * @author Vaipakam Developer Team
 * @notice When the collateral top-up walk finds a loan of a borrowing below
 *         its trigger and the borrowing's collateral reserve is short, part
 *         of the collateral of the borrowing's other loans moves into that
 *         loan's own lien. Nothing leaves the owner's vault and nothing is
 *         sold: one loan's collateral lien goes down by the amount and the
 *         other's goes up by it, in the same vault, for the same asset
 *         (every loan of a borrowing is on one pair).
 *
 *         The rules, each a condition of the security review:
 *         - The owner turns it on per borrowing, with a keep level (a health
 *           factor no source loan falls below). Off by default, and behind
 *           its own ADMIN switch, off by default. On a protected account,
 *           turning it on or lowering the keep level waits the account's
 *           delay; turning it off or raising the keep level is immediate.
 *           Any lock of the owner's account after the setting ends it for
 *           good (the setting stamps the lock generation).
 *         - On need only: a loan is drawn into only when it is below its
 *           trigger (or the reserve topped it up in part in this run), and
 *           only up to the top-up target. The reserve acts first: the walk
 *           runs this step after the reserve's own moves (VLT-167).
 *         - A source gives only what stays above BOTH the keep level and the
 *           release limit of VLT-128 (`PartialWithdrawalFacet
 *           .calculateMaxWithdrawable`, by self-call, never a copy). The keep
 *           level is applied at the lower of the price now and the last
 *           hourly checkpoint, and is never below the top-up target plus
 *           the governed margin.
 *         - Highest-health sources first; lowest-health destinations first.
 *         - No ping-pong: a loan topped up (by the reserve or a shared move)
 *           within the top-up interval is no source, and a loan that gave
 *           collateral in this run is not drawn into.
 *         - Both loans held by the owner, consolidated into the owner's
 *           vault, not busy (the instructions' common skip, and no live
 *           lender sale listing on a source), the pair calm, the owner not
 *           flagged and not locked.
 *         - One event per move ({SharedTopUpMoved}): both loans, the amount,
 *           both health factors before and after, both collateral amounts
 *           after.
 *         The source loan's lender reads {sharedTopUpCoverOf}: whether its
 *         loan's cover may fall to the keep level under a shared top-up.
 * @dev    Its own facet: `StandingInstructionFacet` and the plan host have
 *         no EIP-170 room for it. **Refreshed together with
 *         StandingInstructionFacet** (the walk self-calls {drawShared}),
 *         PartialWithdrawalFacet (the release limit) and CollateralLienFacet
 *         (the two lien moves). Design: `docs/DesignsAndPlans/BorrowingDesign.md`
 *         §19. While a refill of the reserve from the owner's free balance
 *         is due (#4534 step 3b), the step refuses with `SKIP_REFILL_DUE`
 *         (VLT-167), reading the plan host's one refill plan.
 */
contract SharedTopUpFacet is DiamondReentrancyGuard, DiamondAccessControl {
    /// @notice The standing-instruction number this step reports skips under.
    uint8 internal constant INSTRUCTION_SHARED_TOP_UP = LibStandingInstructions.INSTRUCTION_SHARED_TOP_UP;

    /// @dev Margin of gas a move attempt keeps back, as the top-up walk.
    uint256 private constant STEP_GAS_MARGIN = 30_000;

    /// @notice One planned move: `amount` of the collateral leaves
    ///         `fromLoanId`'s lien and joins `toLoanId`'s.
    struct Move {
        uint256 fromLoanId;
        uint256 toLoanId;
        uint256 amount;
        uint256 fromHfBefore;
        uint256 toHfBefore;
    }

    /// @notice A loan the step would draw into but cannot, and why
    ///         (`LibStandingInstructions` reasons). `missing` is the
    ///         collateral still owed to reach the target.
    struct Skip {
        uint256 loanId;
        uint8 reason;
        uint256 missing;
    }

    /// @notice A borrowing's shared top-up as stored and in force.
    struct SharedTopUpView {
        address owner;
        bool enabled;
        LibVaipakam.SharedTopUp live;
        LibVaipakam.SharedTopUp pending;
        uint64 pendingAt;
        bool lapsed;
        LibVaipakam.SharedTopUp inForce;
        uint64 keepFloorHf;
    }

    /// @dev Working figures of one loan in the plan.
    struct Leg {
        uint256 loanId;
        uint256 hf;
        uint256 amount;
    }

    // ─── Events ──────────────────────────────────────────────────────

    /// @notice The shared top-up of `borrowingId` is on, with keep level
    ///         `keepHf`, from now.
    /// @custom:event-category state-change/consent
    event SharedTopUpSet(
        uint256 indexed borrowingId, address indexed owner, address setBy, uint64 keepHf, uint64 settingsVersion
    );

    /// @notice Turning the shared top-up on, or a lower keep level, waits
    ///         `owner`'s protected delay until `effectiveAt`; the setting in
    ///         force stays meanwhile.
    /// @custom:event-category state-change/consent
    event SharedTopUpChangeQueued(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        uint64 keepHf,
        uint64 effectiveAt,
        uint64 settingsVersion
    );

    /// @notice The shared top-up of `borrowingId` is off, and any change
    ///         that was waiting is dropped.
    /// @custom:event-category state-change/consent
    event SharedTopUpCleared(uint256 indexed borrowingId, address indexed owner, address by, uint64 settingsVersion);

    /// @notice One shared top-up move: `amount` of `asset` left
    ///         `fromLoanId`'s collateral lien and joined `toLoanId`'s, in
    ///         `owner`'s vault. No token moved.
    /// @custom:event-category state-change/loan-mutation
    event SharedTopUpMoved(
        uint256 indexed borrowingId,
        uint256 indexed fromLoanId,
        uint256 indexed toLoanId,
        address owner,
        address asset,
        uint256 amount,
        uint256 fromHfBefore,
        uint256 fromHfAfter,
        uint256 toHfBefore,
        uint256 toHfAfter,
        uint256 fromCollateralAfter,
        uint256 toCollateralAfter,
        address caller
    );

    /// @notice The shared top-up switch changed.
    /// @custom:event-category informational/config
    event SharedTopUpEnabledSet(bool enabled, address by);

    /// @notice Same declaration as `StandingInstructionFacet`'s: a loan the
    ///         step would run on was skipped, with the reason.
    /// @custom:event-category informational/notification
    event StandingInstructionSkipped(
        uint256 indexed loanId, uint8 indexed instruction, uint8 reason, uint256 missing, address caller
    );

    /// @notice Same declaration as `StandingInstructionFacet`'s: one move's
    ///         attempt reverted, so nothing moved (`inner` = its selector).
    /// @custom:event-category informational/notification
    event StandingInstructionAttemptFailed(uint256 indexed loanId, uint8 instruction, bytes4 inner);

    // ─── Errors ──────────────────────────────────────────────────────

    /// @notice The shared top-up switch is off.
    error SharedTopUpDisabled();
    /// @notice The borrowing has no collateral top-up set, which the shared
    ///         top-up serves.
    error SharedTopUpNeedsTopUp(uint256 borrowingId);
    /// @notice The keep level is below the top-up target plus the margin.
    error SharedTopUpKeepTooLow(uint64 keepHf, uint64 minHf);
    /// @notice Nothing to clear.
    error SharedTopUpNotSet(uint256 borrowingId);
    /// @notice A move was asked of more than the source may release.
    error SharedTopUpOverLimit(uint256 fromLoanId, uint256 amount, uint256 limit);
    /// @notice A move step ran out of gas.
    error StepOutOfGas();

    // ─── Settings ────────────────────────────────────────────────────

    /// @notice Turn the shared top-up of `borrowingId` on, with keep level
    ///         `keepHf` (1e18). The caller manages the borrowing's owner.
    /// @dev    Refused while the switch is off, without a collateral top-up
    ///         set, for a keep level below the top-up target plus the
    ///         margin, for a flagged caller or owner, on a basket borrowing
    ///         (one loan, so nothing to share), and while the owner's vault
    ///         is locked. On a protected account, turning it on or
    ///         lowering the keep level waits the delay; raising it applies
    ///         now and drops any waiting change.
    function setSharedTopUp(uint256 borrowingId, uint64 keepHf) external nonReentrant {
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.cfgSharedTopUpEnabled) revert SharedTopUpDisabled();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, borrowingId);
        // A basket borrowing holds one loan, so it has no other loan to draw
        // from: refused by name, never stored as a setting that cannot act.
        if (br.collateralAsset == address(0)) revert LibLoanCollateral.BasketNotSupported(msg.sig);
        LibTerms.requireCurrentTerms(msg.sender);
        address owner = br.owner;
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam._assertNotSanctioned(owner);
        if (br.instructions.topUpTriggerHf == 0) revert SharedTopUpNeedsTopUp(borrowingId);
        uint64 floor = _keepFloor(s, br);
        if (keepHf < floor) revert SharedTopUpKeepTooLow(keepHf, floor);
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(owner);
        LibVaipakam.SharedTopUp memory now_ = _inForce(br);
        if (!now_.on || keepHf < now_.keepHf) LibProtectedAccount.requireRaiseOpen(owner);
        LibVaipakam.SharedTopUp memory next = LibVaipakam.SharedTopUp({on: true, keepHf: keepHf});
        uint64 v = LibBorrowing.bumpVersion(br);
        uint32 delay = LibProtectedAccount.governs(c) ? c.delay : 0;
        if (delay != 0 && (!now_.on || keepHf < now_.keepHf)) {
            // A loosening waits; what is in force now stays in force.
            br.sharedLive = now_;
            br.sharedPending = next;
            br.sharedPendingAt = uint64(block.timestamp + delay);
            br.sharedLockGeneration = LibProtectedAccount.lockGeneration(owner);
            emit SharedTopUpChangeQueued(borrowingId, owner, msg.sender, keepHf, br.sharedPendingAt, v);
        } else {
            br.sharedLive = next;
            delete br.sharedPending;
            br.sharedPendingAt = 0;
            br.sharedLockGeneration = LibProtectedAccount.lockGeneration(owner);
            emit SharedTopUpSet(borrowingId, owner, msg.sender, keepHf, v);
        }
    }

    /// @notice Turn the shared top-up of `borrowingId` off, and drop any
    ///         change waiting. Immediate, open whatever the switch. The
    ///         caller manages the borrowing's owner.
    function clearSharedTopUp(uint256 borrowingId) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, borrowingId);
        if (!br.sharedLive.on && br.sharedPendingAt == 0) revert SharedTopUpNotSet(borrowingId);
        delete br.sharedLive;
        delete br.sharedPending;
        br.sharedPendingAt = 0;
        uint64 v = LibBorrowing.bumpVersion(br);
        emit SharedTopUpCleared(borrowingId, br.owner, msg.sender, v);
    }

    /// @notice ADMIN — the shared top-up switch. Off by default. Off refuses
    ///         turning a borrowing's shared top-up on and every move; it
    ///         never refuses turning one off.
    function setSharedTopUpEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().cfgSharedTopUpEnabled = enabled;
        emit SharedTopUpEnabledSet(enabled, msg.sender);
    }

    // ─── Views ───────────────────────────────────────────────────────

    /// @notice Whether the shared top-up switch is on.
    function sharedTopUpEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().cfgSharedTopUpEnabled;
    }

    /// @notice A borrowing's shared top-up as stored, whether a lock ended
    ///         it, the setting in force now, and the lowest keep level a
    ///         setting may name now (the top-up target plus the margin).
    function getSharedTopUp(uint256 borrowingId) external view returns (SharedTopUpView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        v.owner = br.owner;
        v.enabled = s.cfgSharedTopUpEnabled;
        v.live = br.sharedLive;
        v.pending = br.sharedPending;
        v.pendingAt = br.sharedPendingAt;
        v.lapsed = (br.sharedLive.on || br.sharedPendingAt != 0) && _lapsed(br);
        v.inForce = _inForce(br);
        v.keepFloorHf = _keepFloor(s, br);
    }

    /// @notice For the lender of `loanId` (its loan view and sale screen):
    ///         whether the loan's collateral may move to its borrower's other
    ///         loans under a shared top-up, and how far its health factor may
    ///         fall that way (`keepHf`, never past the release limit of
    ///         VLT-128). A waiting change counts, from when it waits: the
    ///         lender sees the lowest level the loan may reach.
    function sharedTopUpCoverOf(uint256 loanId)
        external
        view
        returns (bool on, uint256 borrowingId, uint64 keepHf)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        borrowingId = LibBorrowing.current(s, loanId);
        if (borrowingId == 0 || !LibBorrowing.counts(s, borrowingId, loanId)) return (false, borrowingId, 0);
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        if (_lapsed(br)) return (false, borrowingId, 0);
        if (br.sharedLive.on) (on, keepHf) = (true, br.sharedLive.keepHf);
        if (br.sharedPendingAt != 0 && br.sharedPending.on && (!on || br.sharedPending.keepHf < keepHf)) {
            (on, keepHf) = (true, br.sharedPending.keepHf);
        }
        if (on) {
            uint64 floor = _keepFloor(s, br);
            if (keepHf < floor) keepHf = floor;
        }
    }

    /// @notice What the shared top-up step of `borrowingId` would move now,
    ///         and which loans it would draw into but cannot, and why. The
    ///         walk's step carries out exactly this plan. Empty while the
    ///         switch is off or no setting is in force.
    function previewSharedTopUp(uint256 borrowingId) public view returns (Move[] memory moves, Skip[] memory skips) {
        Leg[] memory none;
        return _preview(borrowingId, none, false);
    }

    /// @notice The same plan as the walk makes it AFTER its reserve step has
    ///         added `reserveAdds` (loan, amount; `hf` unused): each loan the
    ///         reserve tops up enters the draw with the health factor and the
    ///         need left after that add, and leaves it when the add met the
    ///         target, so the order of the draw is the walk's. The one read of
    ///         "what the whole walk adds" (`StandingInstructionPlanFacet.
    ///         topUpNowFor`) asks this with the reserve's own plan, which
    ///         already counts the walk's refill (#4534 step 3b), so no
    ///         "refill due" refusal applies here.
    function previewSharedTopUpAfter(uint256 borrowingId, Leg[] memory reserveAdds)
        external
        view
        returns (Move[] memory moves, Skip[] memory skips)
    {
        return _preview(borrowingId, reserveAdds, true);
    }

    function _preview(uint256 borrowingId, Leg[] memory reserveAdds, bool refillCounted)
        private
        view
        returns (Move[] memory moves, Skip[] memory skips)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        LibVaipakam.SharedTopUp memory st = _inForce(br);
        if (!s.cfgSharedTopUpEnabled || !st.on || br.instructions.topUpTriggerHf == 0) {
            return (moves, skips);
        }
        uint256 keep = st.keepHf;
        {
            uint64 floor = _keepFloor(s, br);
            if (keep < floor) keep = floor;
        }
        (Leg[] memory dests, Leg[] memory sources) = _legs(s, borrowingId, br, keep, reserveAdds);
        if (dests.length == 0) return (moves, skips);
        skips = new Skip[](dests.length);
        uint8 why = _runSkip(s, br);
        // #4534 step 3b (VLT-167) — a refill from the owner's free balance
        // that would move an amount now comes first: the walk runs it before
        // this step, and a refused one never lets this step stand in for it.
        if (why == 0 && !refillCounted && _refillDue(borrowingId)) why = LibStandingInstructions.SKIP_REFILL_DUE;
        if (why != 0) {
            for (uint256 i; i < dests.length; ++i) {
                skips[i] = Skip({loanId: dests[i].loanId, reason: why, missing: dests[i].amount});
            }
            return (moves, skips);
        }
        moves = new Move[](dests.length * sources.length);
        uint256 nMoves;
        uint256 nSkips;
        for (uint256 i; i < dests.length; ++i) {
            uint256 need = dests[i].amount;
            for (uint256 j; j < sources.length && need != 0; ++j) {
                uint256 take = sources[j].amount < need ? sources[j].amount : need;
                if (take == 0) continue;
                sources[j].amount -= take;
                need -= take;
                moves[nMoves++] = Move({
                    fromLoanId: sources[j].loanId,
                    toLoanId: dests[i].loanId,
                    amount: take,
                    fromHfBefore: sources[j].hf,
                    toHfBefore: dests[i].hf
                });
            }
            if (need == dests[i].amount) {
                skips[nSkips++] =
                    Skip({loanId: dests[i].loanId, reason: LibStandingInstructions.SKIP_NO_SOURCE, missing: need});
            }
        }
        assembly ("memory-safe") {
            mstore(moves, nMoves)
            mstore(skips, nSkips)
        }
    }

    // ─── The walk's step ─────────────────────────────────────────────

    /// @notice The shared top-up step of the collateral top-up walk
    ///         (`StandingInstructionFacet.runCollateralTopUp`), run after the
    ///         reserve's own moves. Self-only. Each move is one attempt: a
    ///         refused move is reported and the rest go on. `caller` is the
    ///         walk's caller, named in every event.
    function drawShared(uint256 borrowingId, address caller) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        (Move[] memory moves, Skip[] memory skips) = previewSharedTopUp(borrowingId);
        for (uint256 i; i < skips.length; ++i) {
            emit StandingInstructionSkipped(
                skips[i].loanId, INSTRUCTION_SHARED_TOP_UP, skips[i].reason, skips[i].missing, caller
            );
        }
        for (uint256 i; i < moves.length; ++i) {
            uint256 given = gasleft();
            (bool ok, bytes memory ret) = address(this).call(abi.encodeCall(this.moveShared, (borrowingId, moves[i], caller)));
            if (ok) continue;
            if (bytes4(ret) == StandingInstructionFacet.TopUpNotConsolidated.selector) {
                emit StandingInstructionSkipped(
                    moves[i].toLoanId,
                    INSTRUCTION_SHARED_TOP_UP,
                    LibStandingInstructions.SKIP_NOT_CONSOLIDATED,
                    0,
                    caller
                );
                continue;
            }
            if (LibGasRefusal.starved(ret, given, STEP_GAS_MARGIN)) revert StepOutOfGas();
            bytes4 inner;
            if (ret.length >= 4) inner = bytes4(ret);
            emit StandingInstructionAttemptFailed(moves[i].toLoanId, INSTRUCTION_SHARED_TOP_UP, inner);
            emit StandingInstructionSkipped(
                moves[i].toLoanId, INSTRUCTION_SHARED_TOP_UP, LibStandingInstructions.SKIP_LEG_REFUSED, 0, caller
            );
        }
    }

    /// @notice One move of the plan. Self-only, under the Diamond guard. A
    ///         loan whose position moved is consolidated into the owner's
    ///         vault first; one that cannot be reverts
    ///         `TopUpNotConsolidated`. Every outcome but a move reverts, so
    ///         both loans of a skipped move are left exactly as they were, an
    ///         order anyone posted on the topped-up one included. The source's
    ///         release limit (VLT-128) is read again here, so no move ever
    ///         passes it.
    function moveShared(uint256 borrowingId, Move calldata m, address caller)
        external
        nonReentrant
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address owner = s.borrowings[borrowingId].owner;
        LibVaipakam.Loan storage from = s.loans[m.fromLoanId];
        LibVaipakam.Loan storage to = s.loans[m.toLoanId];
        // A live order gives way or refuses, as when the holder adds it.
        LibLiveOrder.makeWay(m.toLoanId, LibLiveOrder.OrderEnd.CollateralAdded, owner);
        if (!_consolidated(from, m.fromLoanId, owner)) {
            revert StandingInstructionFacet.TopUpNotConsolidated(m.fromLoanId);
        }
        if (!_consolidated(to, m.toLoanId, owner)) revert StandingInstructionFacet.TopUpNotConsolidated(m.toLoanId);
        uint256 limit = abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeCall(PartialWithdrawalFacet.calculateMaxWithdrawable, (m.fromLoanId)), bytes4(0)
            ),
            (uint256)
        );
        if (m.amount > limit) revert SharedTopUpOverLimit(m.fromLoanId, m.amount, limit);

        // Each move states the health factors it found: an earlier move of
        // the same run may already have changed either loan, so the plan's
        // figures are read again here, not reused.
        (, uint256 fromBefore) = _healthFactor(m.fromLoanId);
        (, uint256 toBefore) = _healthFactor(m.toLoanId);

        // The source's lien goes down and the destination's goes up by the
        // same amount, in the same vault: no token moves.
        LibFacet.crossFacetCall(
            abi.encodeCall(CollateralLienFacet.decrementCollateralLien, (m.fromLoanId, m.amount)), bytes4(0)
        );
        LibLoanCollateral.reduce(from, m.amount);
        LibLoanCollateral.add(to, m.amount);
        LibFacet.crossFacetCall(
            abi.encodeCall(CollateralLienFacet.incrementCollateralLien, (m.toLoanId, m.amount)), bytes4(0)
        );
        s.loanRunState[m.toLoanId].lastTopUpAt = uint64(block.timestamp);
        s.loanRunState[m.fromLoanId].lastSharedOutAt = uint64(block.timestamp);
        _emitMoved(borrowingId, owner, from, to, m, fromBefore, toBefore, caller);
    }

    // ─── Internals ───────────────────────────────────────────────────

    function _emitMoved(
        uint256 b,
        address owner,
        LibVaipakam.Loan storage from,
        LibVaipakam.Loan storage to,
        Move calldata m,
        uint256 fromBefore,
        uint256 toBefore,
        address caller
    ) private {
        (, uint256 fromAfter) = _healthFactor(m.fromLoanId);
        (, uint256 toAfter) = _healthFactor(m.toLoanId);
        emit SharedTopUpMoved(
            b,
            m.fromLoanId,
            m.toLoanId,
            owner,
            LibLoanCollateral.asset(from),
            m.amount,
            fromBefore,
            fromAfter,
            toBefore,
            toAfter,
            LibLoanCollateral.amount(from),
            LibLoanCollateral.amount(to),
            caller
        );
    }

    /// @dev True when `loan`'s collateral sits in `owner`'s vault, after a
    ///      consolidation if its position moved there.
    function _consolidated(LibVaipakam.Loan storage loan, uint256 loanId, address owner) private returns (bool) {
        if (loan.borrower == owner) return true;
        LibFacet.crossFacetCall(abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0));
        return loan.borrower == owner;
    }

    /// @dev The destinations (loans in need, lowest health first, each with
    ///      the collateral that brings it to the target) and the sources
    ///      (highest health first, each with what it may give).
    function _legs(
        LibVaipakam.Storage storage s,
        uint256 b,
        LibVaipakam.Borrowing storage br,
        uint256 keep,
        Leg[] memory reserveAdds
    ) private view returns (Leg[] memory dests, Leg[] memory sources) {
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        dests = new Leg[](loans.length);
        sources = new Leg[](loans.length);
        uint256 nD;
        uint256 nS;
        uint256 ratio = _checkpointRatioBps(br.collateralAsset, br.lendingAsset);
        for (uint256 i; i < loans.length; ++i) {
            uint256 loanId = loans[i];
            LibVaipakam.Loan storage loan = s.loans[loanId];
            if (loan.status != LibVaipakam.LoanStatus.Active) continue;
            (bool ok, uint256 hf) = _healthFactor(loanId);
            if (!ok || hf == 0) continue;
            LibVaipakam.LoanRunState storage rs = s.loanRunState[loanId];
            // The loan that receives is cured, and a live order may give way
            // to that; giving collateral away is a withdrawal, so a live
            // order keeps a source's collateral where it is.
            bool dest = _isDest(s, br, rs, hf);
            if (LibStandingInstructions.commonSkip(
                    s,
                    loanId,
                    loan,
                    br.owner,
                    INSTRUCTION_SHARED_TOP_UP,
                    dest ? LibLiveOrder.OrderEnd.CollateralAdded : LibLiveOrder.OrderEnd.CollateralWithdrawn
                ) != 0) {
                continue;
            }
            if (dest) {
                uint256 need = _toTarget(LibLoanCollateral.amount(loan), hf, br.instructions.topUpTargetHf);
                (hf, need) = _afterReserve(reserveAdds, loanId, hf, need, br.instructions.topUpTargetHf);
                if (need != 0) dests[nD++] = Leg({loanId: loanId, hf: hf, amount: need});
            } else if (_mayGive(s, loanId, rs, hf, keep)) {
                uint256 room = _room(loanId, LibLoanCollateral.amount(loan), hf * ratio / 10_000, keep);
                if (room != 0) sources[nS++] = Leg({loanId: loanId, hf: hf, amount: room});
            }
        }
        _sort(dests, nD, true);
        _sort(sources, nS, false);
        assembly ("memory-safe") {
            mstore(dests, nD)
            mstore(sources, nS)
        }
    }

    /// @dev A destination as the reserve step leaves it: the health factor
    ///      rises in proportion to the collateral, so an add of `add` against
    ///      the need `need` to `target` lifts it by `(target - hf) * add /
    ///      need` and leaves `need - add`.
    function _afterReserve(Leg[] memory adds, uint256 loanId, uint256 hf, uint256 need, uint256 target)
        private
        pure
        returns (uint256, uint256)
    {
        for (uint256 i; i < adds.length; ++i) {
            if (adds[i].loanId != loanId || adds[i].amount == 0) continue;
            uint256 add = adds[i].amount;
            if (add >= need) return (target, 0);
            return (hf + (target - hf) * add / need, need - add);
        }
        return (hf, need);
    }

    /// @dev A loan in need: below its trigger and due for a top-up, or
    ///      topped up in part by the reserve in this run and still below the
    ///      target. Never a loan that gave collateral in this run.
    function _isDest(
        LibVaipakam.Storage storage s,
        LibVaipakam.Borrowing storage br,
        LibVaipakam.LoanRunState storage rs,
        uint256 hf
    ) private view returns (bool) {
        if (rs.lastSharedOutAt == block.timestamp) return false;
        uint64 last = rs.lastTopUpAt;
        if (last == block.timestamp) return hf < br.instructions.topUpTargetHf;
        if (hf >= br.instructions.topUpTriggerHf) return false;
        return last == 0 || block.timestamp >= uint256(last) + LibStandingInstructions.cfgInterval(s);
    }

    /// @dev A loan that may give: above the keep level, not topped up within
    ///      the interval (no ping-pong), and no live lender sale listing (a
    ///      pending buyer's terms pin its collateral, as a hand withdrawal).
    function _mayGive(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        LibVaipakam.LoanRunState storage rs,
        uint256 hf,
        uint256 keep
    ) private view returns (bool) {
        if (hf <= keep || s.loanToSaleOfferId[loanId] != 0) return false;
        uint64 last = rs.lastTopUpAt;
        return last == 0 || block.timestamp >= uint256(last) + LibStandingInstructions.cfgInterval(s);
    }

    /// @dev What a source may give: the least of the release limit of VLT-128
    ///      (`calculateMaxWithdrawable`, by self-call) and what keeps its
    ///      health factor at `keep` at the lower price (`hfLow`).
    function _room(uint256 loanId, uint256 collateral, uint256 hfLow, uint256 keep) private view returns (uint256) {
        if (hfLow <= keep) return 0;
        uint256 byKeep = collateral * (hfLow - keep) / hfLow;
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
            abi.encodeCall(PartialWithdrawalFacet.calculateMaxWithdrawable, (loanId))
        );
        if (!ok || ret.length < 32) return 0;
        uint256 limit = abi.decode(ret, (uint256));
        return byKeep < limit ? byKeep : limit;
    }

    /// @dev The share (bps, at most 10,000) of the health factor now that
    ///      stands at the last hourly checkpoint's prices: the collateral
    ///      priced in the lending asset then, against now, when lower. 0
    ///      when a price or the checkpoint cannot be read (no source then).
    function _checkpointRatioBps(address collateralAsset, address lendingAsset) private view returns (uint256) {
        (bool okC, uint256 cNow) = LibPairCalm.price1e18(collateralAsset);
        (bool okP, uint256 pNow) = LibPairCalm.price1e18(lendingAsset);
        if (!okC || !okP || cNow == 0 || pNow == 0) return 0;
        uint256 hour = block.timestamp / 1 hours;
        if (hour == 0) return 0;
        uint256 cThen = LibPairCalm.checkpoint(collateralAsset, hour - 1).price1e18;
        uint256 pThen = LibPairCalm.checkpoint(lendingAsset, hour - 1).price1e18;
        if (cThen == 0 || pThen == 0) return 0;
        // (cThen / pThen) / (cNow / pNow), capped at one.
        uint256 r = cThen * pNow * 10_000 / (pThen * cNow);
        return r > 10_000 ? 10_000 : r;
    }

    /// @dev Why the whole step cannot run now (0 = it can): the owner's
    ///      account locked or replaced, the owner flagged, the pair not
    ///      calm, or a price unreadable.
    /// @dev Whether the borrowing's ONE refill plan
    ///      (`StandingInstructionPlanFacet.refillPlan`) would set an amount
    ///      aside now. A plan that cannot be read is no refill due: the
    ///      refill could not run either.
    function _refillDue(uint256 borrowingId) private view returns (bool) {
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(StandingInstructionPlanFacet.refillPlan, (borrowingId)));
        if (!ok) return false;
        return abi.decode(ret, (StandingInstructionPlanFacet.RefillPlan)).amount != 0;
    }

    function _runSkip(LibVaipakam.Storage storage s, LibVaipakam.Borrowing storage br) private view returns (uint8) {
        s; // the storage pointer keeps the signature of the other reads
        uint8 held = LibStandingInstructions.accountSkip(br.owner, INSTRUCTION_SHARED_TOP_UP);
        if (held != 0) return held;
        if (LibVaipakam.isSanctionedAddress(br.owner)) return LibStandingInstructions.SKIP_SANCTIONED;
        (bool okC, uint256 cNow) = LibPairCalm.price1e18(br.collateralAsset);
        (bool okP, uint256 pNow) = LibPairCalm.price1e18(br.lendingAsset);
        if (!okC || !okP) return LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
        LibPairCalm.Calm calm = LibPairCalm.calmNow(
            br.collateralAsset, br.lendingAsset, cNow, pNow, LibVaipakam.cfgSaleFloor().calmMoveBps
        );
        if (calm == LibPairCalm.Calm.Moving) return LibStandingInstructions.SKIP_NOT_CALM;
        if (calm == LibPairCalm.Calm.NoCheckpoint) return LibStandingInstructions.SKIP_NO_CHECKPOINT;
        return 0;
    }

    /// @dev The setting in force now: none once a lock of the owner's
    ///      account followed the setting; a waiting change once its time has
    ///      come; else the live setting.
    function _inForce(LibVaipakam.Borrowing storage br) private view returns (LibVaipakam.SharedTopUp memory) {
        LibVaipakam.SharedTopUp memory none;
        if (!br.sharedLive.on && br.sharedPendingAt == 0) return none;
        if (_lapsed(br)) return none;
        if (br.sharedPendingAt != 0 && block.timestamp >= br.sharedPendingAt) return br.sharedPending;
        return br.sharedLive;
    }

    function _lapsed(LibVaipakam.Borrowing storage br) private view returns (bool) {
        return br.sharedLockGeneration != LibProtectedAccount.lockGeneration(br.owner);
    }

    /// @dev The lowest keep level: the top-up target plus the governed
    ///      margin, so a source never becomes a top-up candidate straight
    ///      after it gives.
    function _keepFloor(LibVaipakam.Storage storage s, LibVaipakam.Borrowing storage br) private view returns (uint64) {
        return br.instructions.topUpTargetHf + LibStandingInstructions.cfgMargin(s);
    }

    /// @dev Collateral that lifts `hf` to `target`, rounded up (the health
    ///      factor is proportional to the collateral on one pair).
    function _toTarget(uint256 collateral, uint256 hf, uint256 target) private pure returns (uint256) {
        if (target <= hf) return 0;
        return (collateral * (target - hf) + hf - 1) / hf;
    }

    function _healthFactor(uint256 loanId) private view returns (bool ok, uint256 hf) {
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(abi.encodeCall(RiskFacet.calculateHealthFactor, (loanId)));
        if (ok && ret.length >= 32) hf = abi.decode(ret, (uint256));
        else ok = false;
    }

    /// @dev Insertion sort of the first `n` legs by health factor, lowest
    ///      first when `ascending`, else highest first; ties to the lower
    ///      loan id. `n` is bounded by the borrowing's loan cap.
    function _sort(Leg[] memory a, uint256 n, bool ascending) private pure {
        for (uint256 i = 1; i < n; ++i) {
            Leg memory k = a[i];
            uint256 j = i;
            while (j > 0 && _before(k, a[j - 1], ascending)) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = k;
        }
    }

    function _before(Leg memory x, Leg memory y, bool ascending) private pure returns (bool) {
        if (x.hf != y.hf) return ascending ? x.hf < y.hf : x.hf > y.hf;
        return x.loanId < y.loanId;
    }
}
