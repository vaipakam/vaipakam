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
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibGasRefusal} from "../libraries/LibGasRefusal.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibReserveFromVault} from "../libraries/LibReserveFromVault.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibVaultCommitment} from "../libraries/LibVaultCommitment.sol";
import {LibVaultCommitmentTypes} from "../vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {StandingInstructionPlanFacet as Plan} from "./StandingInstructionPlanFacet.sol";

/**
 * @title ReserveRefillFacet — refilling a borrowing's collateral reserve from the owner's free vault balance (#4534 step 3b).
 * @author Vaipakam Developer Team
 * @notice The owner signs a rule (VLT-168) on one borrowing's collateral
 *         reserve: the health factor a refill starts below, the one it
 *         refills towards, the free balance the owner keeps, the most per
 *         refill and per 24 hours (PRM-131, counted per asset across every
 *         borrowing of the vault) and an end date. The rule lives in the
 *         owner's vault (`VaultLedger`), which checks every refill against
 *         it; the platform decides from the health factors that one is due
 *         and how much reaches the target.
 *
 *         The collateral top-up walk (`StandingInstructionFacet
 *         .runCollateralTopUp`) runs {refillStep} first: it sets aside what
 *         the reserve's own balance lacks for the loans below the rule's
 *         trigger, so the walk's one reserve pass applies both, and the
 *         shared draw comes last (VLT-167: reserve, refill, shared draw).
 *
 *         Nothing leaves the owner's vault: the amount stops being the
 *         owner's own balance and joins the reserve's lien, in the same
 *         vault (the VLT-166 rule, `LibReserveFromVault`, shared with the
 *         owner's own funding). One event per refill ({ReserveRefillRun})
 *         beside the vault's own `ReserveRefilled`; a refill that is due and
 *         cannot run says why ({ReserveRefillSkipped}, VLT-047).
 *
 *         The rule ends (VLT-168): the owner withdraws it at the vault, it
 *         passes its end date, a lock holds every refill while it lasts and
 *         the first after an unlock waits an hour, a recovery, an escape or
 *         a change of the vault's owner or signers ends it for good (all the
 *         vault's), and a loan of the borrowing changing borrower holder
 *         ends it (the platform's, at the borrowing's prune, `LibBorrowing`),
 *         as does naming another leg for a basket borrowing's reserve
 *         (`setReserveLeg`: the rule was signed for the leg it names).
 * @dev    Its own facet: `StandingInstructionFacet` has no EIP-170 room for
 *         it. Off by default behind its ADMIN switch. **Refreshed together
 *         with StandingInstructionFacet** (the walk self-calls {refillStep}),
 *         StandingInstructionPlanFacet (the one refill plan) and
 *         SharedTopUpFacet (its "refill due" refusal reads that plan).
 *         Design: issue #4534 (step 3b), `docs/DesignsAndPlans/BorrowingDesign.md`.
 */
contract ReserveRefillFacet is DiamondReentrancyGuard, DiamondAccessControl {
    /// @notice The collateral reserve's kind (kind 0 is the payment reserve,
    ///         which is never refilled from the vault, VLT-157).
    uint8 internal constant RESERVE_COLLATERAL = 1;
    /// @notice The skip reason when a due refill's attempt reverted (beside
    ///         the vault's codes 1-11 and the plan's 12); `inner` names it.
    uint8 internal constant REFILL_REFUSED = 13;
    /// @dev Margin of gas a refill attempt keeps back, as the top-up walk.
    uint256 private constant STEP_GAS_MARGIN = 30_000;

    /// @notice The rule the owner signs, as recorded in their vault.
    struct RefillRuleInput {
        /// @dev A refill is due for loans below this health factor (1e18).
        uint256 triggerHf;
        /// @dev It sets aside what brings them to this one (1e18), never past
        ///      the top-up instruction's own target.
        uint256 targetHf;
        /// @dev The free balance of the asset the owner keeps.
        uint256 floor;
        /// @dev The most one refill sets aside.
        uint256 maxPerRefill;
        /// @dev The most refilled over 24 hours, for the asset, across every
        ///      borrowing of the vault.
        uint256 maxPerWindow;
        /// @dev The rule ends at this time.
        uint64 endsAt;
    }

    // ─── Events ──────────────────────────────────────────────────────

    /// @notice `owner` recorded a refill rule on `borrowingId`'s collateral
    ///         reserve, in their vault, under `commitment`. It replaces any
    ///         earlier rule on that reserve; the vault keeps the last
    ///         refill's time and the window's count.
    /// @custom:event-category state-change/consent
    event ReserveRefillRuleSet(
        uint256 indexed borrowingId,
        address indexed owner,
        bytes32 commitment,
        address asset,
        uint256 triggerHf,
        uint256 targetHf,
        uint256 floor,
        uint256 maxPerRefill,
        uint256 maxPerWindow,
        uint64 endsAt
    );

    /// @notice `amount` of `owner`'s free vault balance of `asset` joined
    ///         `borrowingId`'s collateral reserve under the owner's refill
    ///         rule. Nothing left the vault.
    /// @param reserved What the owner has in that reserve after it.
    /// @param binding  The limit that set the amount (`Plan.BINDS_*`).
    /// @custom:event-category state-change/vault-mutation
    event ReserveRefillRun(
        uint256 indexed borrowingId,
        address indexed owner,
        address asset,
        uint256 amount,
        uint256 reserved,
        uint8 binding,
        address caller
    );

    /// @notice A refill of `borrowingId`'s reserve was due (`gap` lacking)
    ///         and none ran: the vault's reason (1-11), the owner's own
    ///         balance (12) or a refused attempt (13, `inner` its selector).
    ///         `nextAt` is when a time-bound reason lifts (0 otherwise).
    /// @custom:event-category informational/notification
    event ReserveRefillSkipped(
        uint256 indexed borrowingId,
        address indexed owner,
        uint8 reason,
        uint256 nextAt,
        uint256 gap,
        bytes4 inner,
        address caller
    );

    /// @notice The reserve refill switch changed.
    /// @custom:event-category informational/config
    event ReserveRefillEnabledSet(bool enabled, address by);

    // ─── Errors ──────────────────────────────────────────────────────

    /// @notice The reserve refill switch is off.
    error ReserveRefillDisabled();
    /// @notice The borrowing has no collateral top-up set, which a refill
    ///         serves.
    error ReserveRefillNeedsTopUp(uint256 borrowingId);
    /// @notice The reserve's asset has no price, so no health factor can
    ///         ever call for a refill, or a basket borrowing's owner has not
    ///         named the leg its reserve holds yet.
    error ReserveRefillNotOffered(uint256 borrowingId);
    /// @notice The rule's target is above the governed top-up target bound.
    error ReserveRefillTargetTooHigh(uint256 targetHf, uint256 maxHf);
    /// @notice A refill rule is proven by the owner's call or signature; a
    ///         Permit2 proof would pull from the wallet.
    error ReserveRefillTakesNoPermit();
    /// @notice A refill step ran out of gas.
    error StepOutOfGas();

    // ─── The owner's rule ────────────────────────────────────────────

    /// @notice Record the caller's refill rule on `borrowingId`'s
    ///         collateral reserve, in their own vault. The caller is the
    ///         borrowing's owner (the vault the rule binds is theirs, VLT-177)
    ///         and manages their own account. Nothing moves and nothing is
    ///         set aside.
    /// @dev    Refused while the switch is off or the platform paused, for a
    ///         flagged caller, without current Terms, while the account is
    ///         locked, without a collateral top-up set, for unpriced
    ///         collateral, for a target above the top-up target bound, and
    ///         while a loan the borrowing counts keeps its collateral in
    ///         another vault (VLT-166). The vault refuses a trigger not below
    ///         the target, a zero limit and an end date passed (VLT-177).
    function setRefillRule(
        uint256 borrowingId,
        RefillRuleInput calldata rule,
        LibVaultCommitmentTypes.VaultProof calldata proof
    ) external nonReentrant {
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.cfgReserveRefillEnabled) revert ReserveRefillDisabled();
        if (proof.proof == LibVaultCommitmentTypes.PROOF_PERMIT) revert ReserveRefillTakesNoPermit();
        // A rule widens what the vault commits: the strict screen.
        LibVaipakam.assertSettingScreen(msg.sender, true);
        LibProtectedAccount.requireManager(msg.sender);
        LibVaipakam.Borrowing storage br = LibBorrowing.requireExists(s, borrowingId);
        if (br.owner != msg.sender) revert LibBorrowing.BorrowingNotOwner(borrowingId, msg.sender);
        LibTerms.requireCurrentTerms(msg.sender);
        LibProtectedAccount.requirePositionNotHeld(msg.sender);
        if (br.instructions.topUpTriggerHf == 0) revert ReserveRefillNeedsTopUp(borrowingId);
        // A basket borrowing's reserve holds the leg its owner named; until
        // one is named there is nothing to refill.
        address asset = LibBorrowing.collateralReserveAsset(br);
        if (asset == address(0) || !_priced(asset)) revert ReserveRefillNotOffered(borrowingId);
        uint256 maxHf = LibStandingInstructions.cfgTargetMax(s);
        if (rule.targetHf > maxHf) revert ReserveRefillTargetTooHigh(rule.targetHf, maxHf);
        LibBorrowing.prune(s, borrowingId);
        LibReserveFromVault.requireCollateralInOwnersVault(s, borrowingId, msg.sender);
        bytes32 commitment = LibVaultCommitment.open(
            msg.sender,
            LibVaultCommitmentTypes.KIND_RESERVE_REFILL,
            abi.encode(
                proof.nonce,
                proof.deadline,
                uint256(0),
                uint256(0),
                uint256(0),
                borrowingId,
                asset,
                rule.triggerHf,
                rule.targetHf,
                rule.floor,
                rule.maxPerRefill,
                rule.maxPerWindow,
                uint256(rule.endsAt)
            ),
            LibVaultLienTypes.RESERVE,
            LibVaultLienTypes.reserveRef(borrowingId, LibVaultLienTypes.REFILL_RESERVE_KIND),
            proof
        );
        emit ReserveRefillRuleSet(
            borrowingId,
            msg.sender,
            commitment,
            asset,
            rule.triggerHf,
            rule.targetHf,
            rule.floor,
            rule.maxPerRefill,
            rule.maxPerWindow,
            rule.endsAt
        );
    }

    /// @notice ADMIN — the reserve refill switch. Off by default. Off
    ///         refuses recording a rule and every refill; the owner may end
    ///         a rule at their vault whatever the switch.
    function setReserveRefillEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().cfgReserveRefillEnabled = enabled;
        emit ReserveRefillEnabledSet(enabled, msg.sender);
    }

    /// @notice Whether the reserve refill switch is on.
    function reserveRefillEnabled() external view returns (bool) {
        return LibVaipakam.storageSlot().cfgReserveRefillEnabled;
    }

    // ─── The walk's step ─────────────────────────────────────────────

    /// @notice The refill step of the collateral top-up walk, run before
    ///         the reserve's own moves. Self-only. Reads the ONE refill plan
    ///         (`StandingInstructionPlanFacet.refillPlan`): nothing due says
    ///         nothing; due and unable to run reports why; otherwise one
    ///         attempt sets the planned amount aside, a refused attempt
    ///         being reported, never stopping the walk. `caller` is the
    ///         walk's caller.
    function refillStep(uint256 borrowingId, address caller) external {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // A loan whose borrower token left the owner is dropped here, which
        // ends the rule before any refill could serve the borrowing.
        LibBorrowing.prune(s, borrowingId);
        Plan.RefillPlan memory p = abi.decode(
            LibFacet.crossFacetStaticCall(abi.encodeCall(Plan.refillPlan, (borrowingId)), bytes4(0)),
            (Plan.RefillPlan)
        );
        if (p.gap == 0) return;
        address owner = s.borrowings[borrowingId].owner;
        if (p.amount == 0) {
            emit ReserveRefillSkipped(borrowingId, owner, p.reason, p.nextAt, p.gap, bytes4(0), caller);
            return;
        }
        uint256 given = gasleft();
        (bool ok, bytes memory ret) =
            address(this).call(abi.encodeCall(this.refillApply, (borrowingId, p.amount, p.binding, caller)));
        if (ok) return;
        if (LibGasRefusal.starved(ret, given, STEP_GAS_MARGIN)) revert StepOutOfGas();
        bytes4 inner;
        if (ret.length >= 4) inner = bytes4(ret);
        emit ReserveRefillSkipped(borrowingId, owner, REFILL_REFUSED, 0, p.gap, inner, caller);
    }

    /// @notice One refill. Self-only, under the Diamond guard, as one
    ///         attempt of {refillStep}. The owner's own balance is spent by
    ///         the VLT-166 rule, the vault checks and records the refill
    ///         under the owner's rule (all or nothing), and the reserve's
    ///         lien is booked here, in the same step, so a second run in the
    ///         same block sees both debits.
    function refillApply(uint256 borrowingId, uint256 amount, uint8 binding, address caller) external nonReentrant {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = s.borrowings[borrowingId];
        address owner = br.owner;
        address asset = LibBorrowing.collateralReserveAsset(br);
        LibReserveFromVault.spend(s, borrowingId, owner, asset, amount);
        LibVaultLedger.refillReserve(owner, borrowingId, amount);
        uint256 reserved = LibEncumbrance.lienBorrowingReserve(borrowingId, owner, RESERVE_COLLATERAL, amount);
        emit ReserveRefillRun(borrowingId, owner, asset, amount, reserved, binding, caller);
    }

    // ─── Internals ───────────────────────────────────────────────────

    function _priced(address asset) private view returns (bool) {
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(abi.encodeCall(OracleFacet.checkLiquidity, (asset)));
        return ok && ret.length >= 32
            && abi.decode(ret, (LibVaipakam.LiquidityStatus)) == LibVaipakam.LiquidityStatus.Liquid;
    }
}
