// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {ExitInstructionFacet} from "./ExitInstructionFacet.sol";

/**
 * @title ExitInstructionSettingsFacet — the settings of "sell and repay before liquidation" (#3752, Borrowing A).
 * @author Vaipakam Developer Team
 * @notice Where a borrowing's exit instruction is set, cleared and read, and
 *         where its governed bounds live. The level, tolerance, target and
 *         fast-market switch are the borrowing's settings (Borrowing A
 *         ruling 1); `ExitInstructionFacet` runs them, one loan at a time.
 *
 *         On a protected account a change that can sell more collateral or
 *         at a worse price (setting it, a higher level or target, a looser
 *         tolerance, the fast-market switch on, a different form) waits the
 *         account's delay, and the old settings run until it ends; a change
 *         that can only lessen either is immediate.
 * @dev    Split off `ExitInstructionFacet` along its settings / execution
 *         seam when Borrowing A took that facet over EIP-170, the way
 *         `AutoLifecycleSettingsFacet` sits beside `AutoLifecycleFacet`.
 *         Whether a loan can carry the settings is the executor's rule
 *         (`requireExitSettingsCarriable`), asked for every loan the
 *         borrowing counts. The events and errors are declared identically
 *         on both facets, so their topics and selectors are one.
 *         **Refreshed together with ExitInstructionFacet**.
 *         Design: `docs/DesignsAndPlans/ExitBeforeLiquidationDesign.md` §4.1.
 */
contract ExitInstructionSettingsFacet is DiamondAccessControl, DiamondReentrancyGuard {
    // ─── Types ───────────────────────────────────────────────────────

    /// @notice The holder's settings, as {setExitInstruction} takes them.
    /// @param form            `EXIT_FORM_CLOSE` (1) or `EXIT_FORM_REDUCE` (2).
    /// @param actInFastMarket Switch the calm-market wait off (off by default).
    /// @param toleranceBps    How far below the oracle value the sale may fill;
    ///                        0 takes the default (1%).
    /// @param levelHf         1e18 health factor below which it runs.
    /// @param targetHf        1e18 health factor a reduction restores; ignored
    ///                        for a close.
    struct ExitInput {
        uint8 form;
        bool actInFastMarket;
        uint16 toleranceBps;
        uint64 levelHf;
        uint64 targetHf;
    }

    /// @notice A borrowing's exit instruction as stored, with the settings
    ///         in force now (a waiting change whose time has come counts).
    struct ExitInstructionView {
        address owner;
        LibVaipakam.ExitSettings live;
        LibVaipakam.ExitSettings pending;
        uint64 pendingAt;
        LibVaipakam.ExitSettings inForce;
        uint64 settingsVersion;
    }

    /// @notice The governed bounds, resolved (0 fields read as defaults).
    struct ExitConfigView {
        uint64 levelMinHf;
        uint64 levelMaxHf;
        uint16 toleranceMinBps;
        uint16 toleranceMaxBps;
        uint16 toleranceDefaultBps;
        uint64 targetMaxHf;
        uint64 minMarginHf;
        uint256 reduceIntervalSeconds;
    }

    // ─── Events ──────────────────────────────────────────────────────

    /// @notice The exit instruction of borrowing `borrowingId` (owned by
    ///         `owner`) now in force for every loan that counts in it.
    /// @custom:event-category state-change/loan-mutation
    event ExitInstructionSet(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        LibVaipakam.ExitSettings settings,
        uint64 settingsVersion
    );

    /// @notice A change that waits out `owner`'s protected delay: `settings`
    ///         replace the ones in force from `effectiveAt`. The settings in
    ///         force run until then.
    /// @custom:event-category state-change/loan-mutation
    event ExitInstructionChangeQueued(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        LibVaipakam.ExitSettings settings,
        uint64 effectiveAt,
        uint64 settingsVersion
    );

    /// @notice The exit instruction of borrowing `borrowingId` was cleared,
    ///         with any change that was waiting.
    /// @custom:event-category state-change/loan-mutation
    event ExitInstructionCleared(
        uint256 indexed borrowingId, address indexed owner, address by, uint64 settingsVersion
    );

    /// @notice The governed bounds changed.
    /// @custom:event-category informational/config
    event ExitInstructionConfigSet(uint64 levelMinHf, uint64 levelMaxHf, uint16 toleranceMinBps);

    // ─── Errors ──────────────────────────────────────────────────────

    error ExitFormInvalid(uint8 form);
    error ExitLevelOutOfBounds(uint64 levelHf, uint64 minHf, uint64 maxHf);
    error ExitTargetOutOfBounds(uint64 targetHf, uint64 minHf, uint64 maxHf);
    error ExitToleranceOutOfBounds(uint16 toleranceBps, uint16 minBps, uint16 maxBps);
    error ExitInstructionNotSet(uint256 loanId, uint8 form);
    error ExitInstructionConfigInvalid();

    // ─── Settings ────────────────────────────────────────────────────

    /// @notice Set the exit instruction of a borrowing (Borrowing A ruling
    ///         1: the level, target, tolerance and fast-market switch are the
    ///         borrowing's settings). Name the borrowing, or a loan (its
    ///         borrowing; for a loan in none, one opened for its holder at
    ///         first use). The
    ///         caller manages the borrowing's owner.
    /// @dev    Refused unless every loan that counts in the borrowing could
    ///         run it (see `ExitInstructionFacet.requireExitCarriable`), for a flagged caller or
    ///         owner, and while the borrowing's collateral top-up would not
    ///         act first. On a protected account a change that loosens (see
    ///         the contract notice) waits the account's delay; one that does
    ///         not applies now and drops any change that was waiting.
    /// @return b The borrowing set.
    function setExitInstruction(uint256 borrowingId, uint256 loanId, ExitInput calldata cfg)
        external
        nonReentrant
        returns (uint256 b)
    {
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.resolveOrOpen(s, borrowingId, loanId);
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, b);
        // #3734 — a standing instruction is a standing commitment. #3864 —
        // the Terms part alone: the sale it runs helps the loan end, so a
        // closing network leaves the setting open (LegalFacet's header).
        LibTerms.requireCurrentTerms(msg.sender);
        address owner = br.owner;
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibVaipakam._assertNotSanctioned(owner);

        LibVaipakam.ExitSettings memory next = _validated(s, cfg);
        LibStandingInstructions.requireExitBelowTopUp(
            next.levelHf, br.instructions.topUpTriggerHf, LibStandingInstructions.cfgMargin(s)
        );
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        for (uint256 i; i < loans.length; ++i) {
            // The one carriage rule, on the executor (it sizes a reduction
            // with the run's own search).
            LibFacet.crossFacetStaticCall(
                abi.encodeCall(ExitInstructionFacet.requireExitSettingsCarriable, (loans[i], owner, next)), bytes4(0)
            );
        }

        LibStandingInstructions.promoteExit(s, b, br);
        uint64 v = LibBorrowing.bumpVersion(br);
        uint32 delay = _delayOf(owner);
        if (delay != 0 && _loosens(br.exitLive, next)) {
            // A loosening waits the delay, and is refused while the owner's
            // vault is locked (`queueExitChange`): a lock holds the
            // settings where they are. A tightening applies at once below.
            uint64 at = uint64(block.timestamp + delay);
            LibStandingInstructions.queueExitChange(s, b, br, next, at);
            emit ExitInstructionChangeQueued(b, owner, msg.sender, next, at, v);
        } else {
            br.exitLive = next;
            LibStandingInstructions.dropExitChange(s, b, br);
            emit ExitInstructionSet(b, owner, msg.sender, next, v);
        }
    }

    /// @notice Clear a borrowing's exit instruction and any change waiting.
    ///         Immediate. The caller manages the borrowing's owner.
    function clearExitInstruction(uint256 borrowingId) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, borrowingId);
        if (br.exitLive.form == LibVaipakam.EXIT_FORM_NONE && br.exitPendingAt == 0) {
            revert ExitInstructionNotSet(0, 0);
        }
        delete br.exitLive;
        LibStandingInstructions.dropExitChange(s, borrowingId, br);
        uint64 v = LibBorrowing.bumpVersion(br);
        emit ExitInstructionCleared(borrowingId, br.owner, msg.sender, v);
    }

    // ─── Views and governance ────────────────────────────────────────

    /// @notice A borrowing's exit instruction as stored and the settings in
    ///         force now. A loan's instruction is its borrowing's
    ///         (`BorrowingFacet.borrowingOf`).
    function getExitInstruction(uint256 borrowingId) external view returns (ExitInstructionView memory v) {
        LibVaipakam.Borrowing storage br = LibVaipakam.storageSlot().borrowings[borrowingId];
        v.owner = br.owner;
        v.live = br.exitLive;
        v.pending = br.exitPending;
        v.pendingAt = br.exitPendingAt;
        v.inForce = LibStandingInstructions.exitInForce(br);
        v.settingsVersion = br.settingsVersion;
    }

    /// @notice The governed bounds, resolved.
    function getExitInstructionConfig() external view returns (ExitConfigView memory c) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (c.levelMinHf, c.levelMaxHf) = _levelBounds(s);
        c.toleranceMinBps = _toleranceMin(s);
        c.toleranceMaxBps = uint16(LibVaipakam.cfgMaxSwapToRepaySlippageBps());
        c.toleranceDefaultBps = LibVaipakam.EXIT_TOLERANCE_DEFAULT_BPS;
        c.targetMaxHf = LibStandingInstructions.cfgTargetMax(s);
        c.minMarginHf = LibStandingInstructions.cfgMargin(s);
        c.reduceIntervalSeconds = LibStandingInstructions.cfgInterval(s);
    }

    /// @notice Set the governed bounds (0 = default). The level stays above
    ///         1.0 and at most 2.0, the least tolerance at least 0.1%.
    function setExitInstructionConfig(LibVaipakam.ExitInstructionConfig calldata c)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint64 lo = c.levelMinHf == 0 ? LibVaipakam.EXIT_LEVEL_MIN_HF_DEFAULT : c.levelMinHf;
        uint64 hi = c.levelMaxHf == 0 ? LibVaipakam.EXIT_LEVEL_MAX_HF_DEFAULT : c.levelMaxHf;
        uint16 tol = c.toleranceMinBps == 0 ? LibVaipakam.EXIT_TOLERANCE_MIN_BPS_DEFAULT : c.toleranceMinBps;
        if (
            lo <= LibVaipakam.STANDING_HF_FLOOR || hi > LibVaipakam.EXIT_LEVEL_CEILING || lo > hi
                || tol < LibVaipakam.EXIT_TOLERANCE_MIN_FLOOR_BPS || tol > LibVaipakam.EXIT_TOLERANCE_DEFAULT_BPS
        ) revert ExitInstructionConfigInvalid();
        LibVaipakam.storageSlot().exitInstructionCfg = c;
        emit ExitInstructionConfigSet(c.levelMinHf, c.levelMaxHf, c.toleranceMinBps);
    }

    // ─── Internals ───────────────────────────────────────────────────

    /// @dev Checks a setting against the governed bounds and returns it as
    ///      stored (tolerance defaulted, a close's target 0).
    function _validated(LibVaipakam.Storage storage s, ExitInput calldata cfg)
        private
        view
        returns (LibVaipakam.ExitSettings memory n)
    {
        if (cfg.form != LibVaipakam.EXIT_FORM_CLOSE && cfg.form != LibVaipakam.EXIT_FORM_REDUCE) {
            revert ExitFormInvalid(cfg.form);
        }
        (uint64 lo, uint64 hi) = _levelBounds(s);
        if (cfg.levelHf < lo || cfg.levelHf > hi) revert ExitLevelOutOfBounds(cfg.levelHf, lo, hi);
        uint16 cap = uint16(LibVaipakam.cfgMaxSwapToRepaySlippageBps());
        uint16 tol = cfg.toleranceBps;
        if (tol == 0) tol = LibVaipakam.EXIT_TOLERANCE_DEFAULT_BPS < cap ? LibVaipakam.EXIT_TOLERANCE_DEFAULT_BPS : cap;
        uint16 tolMin = _toleranceMin(s);
        if (tol < tolMin || tol > cap) revert ExitToleranceOutOfBounds(tol, tolMin, cap);
        n.form = cfg.form;
        n.actInFastMarket = cfg.actInFastMarket;
        n.toleranceBps = tol;
        n.levelHf = cfg.levelHf;
        if (cfg.form == LibVaipakam.EXIT_FORM_REDUCE) {
            uint64 tMin = cfg.levelHf + LibStandingInstructions.cfgMargin(s);
            uint64 tMax = LibStandingInstructions.cfgTargetMax(s);
            if (cfg.targetHf < tMin || cfg.targetHf > tMax) revert ExitTargetOutOfBounds(cfg.targetHf, tMin, tMax);
            n.targetHf = cfg.targetHf;
        }
    }

    /// @dev One rule for the protected delay (design §4.1): a change waits
    ///      when it can cause more collateral to be sold, or sold at a worse
    ///      price. From nothing, every setting does.
    function _loosens(LibVaipakam.ExitSettings memory cur, LibVaipakam.ExitSettings memory next)
        private
        pure
        returns (bool)
    {
        return cur.form == LibVaipakam.EXIT_FORM_NONE || next.form != cur.form || next.levelHf > cur.levelHf
            || next.targetHf > cur.targetHf || next.toleranceBps > cur.toleranceBps
            || (next.actInFastMarket && !cur.actInFastMarket);
    }

    /// @dev The owner's protected delay, 0 when protected mode does not
    ///      govern the account.
    function _delayOf(address owner) private view returns (uint32) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(owner);
        return LibProtectedAccount.governs(c) ? c.delay : 0;
    }

    function _levelBounds(LibVaipakam.Storage storage s) private view returns (uint64 lo, uint64 hi) {
        lo = s.exitInstructionCfg.levelMinHf;
        if (lo == 0) lo = LibVaipakam.EXIT_LEVEL_MIN_HF_DEFAULT;
        hi = s.exitInstructionCfg.levelMaxHf;
        if (hi == 0) hi = LibVaipakam.EXIT_LEVEL_MAX_HF_DEFAULT;
    }

    function _toleranceMin(LibVaipakam.Storage storage s) private view returns (uint16 v) {
        v = s.exitInstructionCfg.toleranceMinBps;
        if (v == 0) v = LibVaipakam.EXIT_TOLERANCE_MIN_BPS_DEFAULT;
    }
}
