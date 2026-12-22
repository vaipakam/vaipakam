// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibLienDraw} from "../libraries/LibLienDraw.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibSettlement} from "../libraries/LibSettlement.sol";
import {LibStandingInstructions} from "../libraries/LibStandingInstructions.sol";
import {LibRepaymentPayer} from "../libraries/LibRepaymentPayer.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibInterestPayment, IInterestPaymentHost} from "../libraries/LibInterestPayment.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {TreasuryParkFacet} from "./TreasuryParkFacet.sol";
import {StandingInstructionPlanFacet as Plan} from "./StandingInstructionPlanFacet.sol";
import {SharedTopUpFacet} from "./SharedTopUpFacet.sol";
import {ReserveRefillFacet} from "./ReserveRefillFacet.sol";
import {LibGasRefusal} from "../libraries/LibGasRefusal.sol";
import {LibVaultCommitment} from "../libraries/LibVaultCommitment.sol";
import {LibVaultCommitmentTypes} from "../vault/LibVaultCommitmentTypes.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {LibReserveFromVault} from "../libraries/LibReserveFromVault.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";

/**
 * @title StandingInstructionFacet — standing instructions on a borrowing (#3681, Borrowing A).
 * @notice The owner of a BORROWING (a record over their loans on one pair,
 *         `LibBorrowing`) may place a reserve in their own vault and switch on
 *         up to three instructions, which anyone may then run:
 *
 *         1. Keep my loans healthy ({runCollateralTopUp}): below the owner's
 *            trigger health factor, move collateral from the collateral
 *            reserve into a loan's lien until its health factor is back at
 *            the owner's target (or the reserve is used up).
 *         2. Pay my interest, and 3. Repay at the due date ({runPayments}):
 *            from a period's end, pay the period's unpaid interest; from the
 *            owner's chosen time before the due date until grace ends, repay
 *            a loan in full, all or nothing.
 *
 *         The reserve is the limit: an instruction spends only what the owner
 *         placed in the borrowing's reserve, and only on a loan that counts
 *         in that borrowing. Each step names the BORROWING, never a loan, and
 *         walks its loans in an order the contract fixes (BorrowingDesign
 *         §5): the top-up goes to the lowest health factor first; the one
 *         payment step pays every payment that can run now in the order each
 *         fell due (interest at its period's end, a repayment at the due
 *         date), ties to the lower loan id and to interest first. The caller
 *         chooses nothing and receives nothing, so no keeper permission
 *         guards these steps.
 *
 *         The reserve is two balances per borrowing and depositor, both in
 *         the depositor's own vault and encumbered there (`LibEncumbrance` is
 *         their one writer): the PAYMENT reserve in the lending asset (also
 *         drawn by an automatic extension's charge, under the fence in
 *         `AutoLifecycleFacet`), and the COLLATERAL reserve in the collateral
 *         asset. The collateral reserve is not collateral: no liquidation or
 *         default takes it and no health factor counts it until instruction 1
 *         moves it into a lien.
 *
 *         A loan an instruction cannot serve for a reason its owner should
 *         hear about (the account is locked, a competing close-out is live,
 *         the reserve is empty or short, the price is unavailable, the asset
 *         or platform is paused) is skipped with {StandingInstructionSkipped}
 *         and the walk goes on. Each loan is settled through its own
 *         self-call, so one loan's failure unwinds alone. A walk with nothing
 *         to do reverts by name.
 *
 * @dev    Designs: `docs/DesignsAndPlans/StandingInstructionsDesign.md` and
 *         `BorrowingDesign.md`. Interest is booked through `LibInterestPayment`,
 *         hosted on `RepayPeriodicFacet.bookInterestPayment`. A full
 *         repayment runs through `RepayFacet.repayLoan` (bound to the
 *         reserve), the ordinary repayment with the owner's payment reserve
 *         as the payer. The walks hold no Diamond guard of their own: each
 *         loan's step takes it, and a transient walk lock stops a second walk
 *         starting inside a step.
 */
contract StandingInstructionFacet is DiamondAccessControl, DiamondReentrancyGuard {
    // ─── Types ───────────────────────────────────────────────────────

    /// @notice The owner's settings, as {setStandingInstructions} takes them.
    /// @param topUpTriggerHf   1e18 health factor below which instruction 1
    ///                         runs; 0 switches it off.
    /// @param topUpTargetHf    1e18 health factor instruction 1 restores.
    /// @param payInterest      Instruction 2 on.
    /// @param repayAtDue       Instruction 3 on.
    /// @param repayLeadSeconds How long before the due date instruction 3 may
    ///                         run (0 = at the due date; at most one day).
    struct InstructionInput {
        uint64 topUpTriggerHf;
        uint64 topUpTargetHf;
        bool payInterest;
        bool repayAtDue;
        uint32 repayLeadSeconds;
    }


    // ─── Events ──────────────────────────────────────────────────────

    /// @notice `holder` placed `amount` from their wallet into their own
    ///         vault, reserved for `borrowingId` (`kind`: 0 payment, 1
    ///         collateral).
    /// @param reserved What the holder has in that reserve after it.
    /// @custom:event-category state-change/vault-mutation
    event BorrowingReserveFunded(
        uint256 indexed borrowingId,
        address indexed holder,
        uint8 kind,
        address asset,
        uint256 amount,
        uint256 reserved
    );

    /// @notice #4534 — `holder` reserved `amount` of their own free vault
    ///         balance for `borrowingId` (`kind` 1, the collateral reserve).
    ///         Nothing left the vault; the amount stopped being the holder's
    ///         own withdrawable balance and joined the reserve.
    /// @param reserved What the holder has in that reserve after it.
    /// @custom:event-category state-change/vault-mutation
    event BorrowingReserveFundedFromVault(
        uint256 indexed borrowingId,
        address indexed holder,
        uint8 kind,
        address asset,
        uint256 amount,
        uint256 reserved
    );

    /// @notice A depositor took `amount` of their unused reserve back into
    ///         their own free vault balance.
    /// @param reserved What is left in that reserve.
    /// @custom:event-category state-change/vault-mutation
    event BorrowingReserveWithdrawn(
        uint256 indexed borrowingId,
        address indexed holder,
        uint8 kind,
        address asset,
        uint256 amount,
        uint256 reserved
    );

    /// @notice The instructions for `borrowingId` were set by `setBy`.
    /// @param settingsVersion The borrowing's settings version after it.
    /// @custom:event-category state-change/loan-mutation
    event StandingInstructionsSet(
        uint256 indexed borrowingId,
        address indexed owner,
        address setBy,
        uint64 topUpTriggerHf,
        uint64 topUpTargetHf,
        bool payInterest,
        bool repayAtDue,
        uint32 repayLeadSeconds,
        uint64 settingsVersion
    );

    /// @notice The instructions for `borrowingId` were cleared.
    /// @custom:event-category state-change/loan-mutation
    event StandingInstructionsCleared(
        uint256 indexed borrowingId, address indexed owner, address by, uint64 settingsVersion
    );

    /// @notice Instruction 1 ran on one loan: `amount` moved from the
    ///         borrowing's collateral reserve into the loan's collateral, in
    ///         the same vault.
    /// @param newCollateralAmount The loan's collateral after the top-up.
    /// @param hfBefore    The health factor before (1e18).
    /// @param hfAfter     The health factor after (1e18; 0 if unreadable).
    /// @param reserveLeft What is left in the collateral reserve.
    /// @custom:event-category state-change/loan-mutation
    event CollateralTopUpRun(
        uint256 indexed loanId,
        uint256 indexed borrowingId,
        address holder,
        uint256 amount,
        uint256 newCollateralAmount,
        uint256 hfBefore,
        uint256 hfAfter,
        uint256 reserveLeft,
        address caller
    );

    /// @notice #4537 A4 — instruction 1 ran on a basket loan: `amount` of
    ///         `asset` moved from the borrowing's collateral reserve into the
    ///         basket's leg `legIndex`, in the same vault. Emitted in place of
    ///         {CollateralTopUpRun}, which names no leg.
    /// @param newLegAmount The leg's amount after the top-up.
    /// @param hfBefore     The basket health factor before (1e18).
    /// @param hfAfter      The basket health factor after (1e18; 0 if unreadable).
    /// @param reserveLeft  What is left in the collateral reserve.
    /// @custom:event-category state-change/loan-mutation
    event BasketLegTopUpRun(
        uint256 indexed loanId,
        uint256 indexed borrowingId,
        address holder,
        address asset,
        uint256 legIndex,
        uint256 amount,
        uint256 newLegAmount,
        uint256 hfBefore,
        uint256 hfAfter,
        uint256 reserveLeft,
        address caller
    );

    /// @notice #4537 A4 — the owner named `asset`, one of the basket loan's
    ///         legs, as what basket borrowing `borrowingId`'s collateral
    ///         reserve holds and its top-up adds to.
    /// @custom:event-category state-change/loan-mutation
    event ReserveLegSet(uint256 indexed borrowingId, address indexed owner, address by, address asset, uint64 settingsVersion);

    /// @notice Instruction 2 ran on one loan: `amount` of the period's
    ///         `shortfall` was paid from the borrowing's payment reserve. The
    ///         lender, seller and treasury split is in
    ///         `LibInterestPayment.InterestPaymentBooked`.
    /// @param periodClosed True when the payment closed the period.
    /// @param reserveLeft  What is left in the payment reserve.
    /// @custom:event-category state-change/loan-mutation
    event InterestPaidFromReserve(
        uint256 indexed loanId,
        uint256 indexed borrowingId,
        address holder,
        uint256 amount,
        uint256 shortfall,
        bool periodClosed,
        uint256 reserveLeft,
        address caller
    );

    /// @notice The reserve-paid legs of a repayment. A parked leg is one the
    ///         token refused to deliver: it waits in `holder`'s vault under a
    ///         lien, as after a hand repayment, and the host's
    ///         `TreasuryShareParked` / `SettlementLegParked` name it.
    /// @custom:event-category state-change/loan-mutation
    event RepaymentLegsFromReserve(
        uint256 indexed loanId,
        address indexed holder,
        uint256 treasuryShare,
        uint256 lenderDue,
        bool treasuryParked,
        bool lenderParked
    );

    /// @notice One loan's step reverted and that loan was skipped
    ///         ({SKIP_LEG_REFUSED}); `inner` is the attempt's own error
    ///         selector (0 for a bare revert), so the cause is on record.
    /// @custom:event-category informational/notification
    event StandingInstructionAttemptFailed(uint256 indexed loanId, uint8 instruction, bytes4 inner);

    /// @notice Instruction 3 ran: the loan was repaid in full from the
    ///         borrowing's payment reserve (`RepayFacet`'s `LoanRepaid` and
    ///         `LoanSettlementBreakdown` carry the split).
    /// @custom:event-category state-change/loan-mutation
    event DueRepaymentRun(
        uint256 indexed loanId,
        uint256 indexed borrowingId,
        address holder,
        uint256 amount,
        uint256 reserveLeft,
        address caller
    );

    /// @notice An instruction could not run on `loanId` and changed nothing
    ///         for it. `missing` is how much the reserve lacks for a
    ///         repayment (`reason` {SKIP_RESERVE_SHORT}), else 0.
    /// @custom:event-category informational/notification
    event StandingInstructionSkipped(
        uint256 indexed loanId,
        uint8 indexed instruction,
        uint8 reason,
        uint256 missing,
        address caller
    );

    /// @notice The governed bounds changed.
    /// @custom:event-category informational/config
    event StandingInstructionConfigSet(
        uint64 triggerMinHf,
        uint64 triggerMaxHf,
        uint64 targetMaxHf,
        uint64 minMarginHf,
        uint32 topUpIntervalSeconds
    );

    // ─── Constants ───────────────────────────────────────────────────

    uint8 internal constant RESERVE_PAYMENT = 0;
    /// @dev `SettlementLegFacet`'s source for a share already in a vault.
    uint8 private constant FROM_VAULT = 1;
    uint8 internal constant RESERVE_COLLATERAL = 1;

    uint8 internal constant INSTRUCTION_TOP_UP = LibStandingInstructions.INSTRUCTION_TOP_UP;
    uint8 internal constant INSTRUCTION_PAY_INTEREST = LibStandingInstructions.INSTRUCTION_PAY_INTEREST;
    uint8 internal constant INSTRUCTION_REPAY_AT_DUE = LibStandingInstructions.INSTRUCTION_REPAY_AT_DUE;

    uint8 internal constant SKIP_RESERVE_EMPTY = LibStandingInstructions.SKIP_RESERVE_EMPTY;
    uint8 internal constant SKIP_RESERVE_SHORT = LibStandingInstructions.SKIP_RESERVE_SHORT;
    uint8 internal constant SKIP_PRICE_UNAVAILABLE = LibStandingInstructions.SKIP_PRICE_UNAVAILABLE;
    uint8 internal constant SKIP_ACCOUNT_LOCKED = LibStandingInstructions.SKIP_ACCOUNT_LOCKED;
    uint8 internal constant SKIP_NOT_CONSOLIDATED = LibStandingInstructions.SKIP_NOT_CONSOLIDATED;
    uint8 internal constant SKIP_LEG_REFUSED = LibStandingInstructions.SKIP_LEG_REFUSED;
    uint8 internal constant SKIP_SANCTIONED = LibStandingInstructions.SKIP_SANCTIONED;

    /// @dev What the walk itself needs after a failed step to record it and
    ///      carry on; a step whose failure left less (beside the share
    ///      `LibGasRefusal.starved` requires) reverts the whole walk instead,
    ///      so withholding gas can never turn a payable loan into a skip.
    uint256 private constant STEP_GAS_MARGIN = 30_000;

    // ─── Errors ──────────────────────────────────────────────────────

    error LoanReserveZeroAmount();
    error LoanReserveNotOffered(uint256 borrowingId, uint8 kind);
    /// @notice #4534 — a reserve funded from the vault takes no Permit2
    ///         proof: that proof pulls from the wallet.
    error ReserveFromVaultTakesNoPermit();
    /// @notice A setting a loan of the borrowing cannot carry, named.
    error StandingInstructionNotOffered(uint256 loanId, uint8 instruction);
    error TopUpBoundsInvalid(uint64 triggerHf, uint64 targetHf);
    error RepayLeadTooLong(uint32 leadSeconds, uint32 max);
    /// @notice The due date already has a plan (the borrowing's automatic
    ///         extension limits, a loan's automatic refinance limits, or the
    ///         repay instruction).
    error DueDatePlanExists(uint256 loanId);
    error StandingInstructionNotSet(uint256 borrowingId, uint8 instruction);
    /// @notice A walk found nothing to run and nothing to skip.
    error NothingToRun(uint256 borrowingId, uint8 instruction);
    /// @notice A loan's step ran out of the gas it was given; the walk
    ///         reverts so no loan is skipped for want of gas.
    error StepOutOfGas();
    error StandingInstructionConfigInvalid();
    /// @notice #4537 A4 — a basket borrowing holds one loan for its top-up:
    ///         `loanId` would be beside another loan, or the borrowing holds
    ///         none to name a leg of.
    error BasketBorrowingOneLoan(uint256 borrowingId, uint256 loanId);
    /// @notice #4537 A4 — `asset` is no leg of the basket borrowing's loan,
    ///         or the borrowing is not a basket borrowing.
    error ReserveLegInvalid(uint256 borrowingId, address asset);
    /// @notice #4537 A4 — the reserve leg changes only while the owner's
    ///         collateral reserve for the borrowing is empty.
    error ReserveLegInUse(uint256 borrowingId, uint256 reserved);
    /// @notice #4537 A4 — a basket borrowing's top-up needs the reserve leg
    ///         named first ({setReserveLeg}).
    error ReserveLegNotSet(uint256 borrowingId);

    // ─── The borrowing reserve ───────────────────────────────────────

    /// @notice Place `amount` from the caller's wallet into their own vault,
    ///         reserved for a borrowing: kind 0 the lending asset (payment
    ///         reserve), kind 1 the collateral asset (collateral reserve).
    ///         Name the borrowing, or a loan (its borrowing; for a loan in
    ///         none, one opened for it in the same call).
    /// @dev    Only the borrowing's owner, acting as its own manager, may
    ///         fund. Refused for a paused asset and for a sanctioned wallet
    ///         (Tier-1). The collateral reserve is offered only for a liquid,
    ///         priced ERC-20 collateral, since instruction 1 has no trigger
    ///         without a health factor. Funded under the caller's own
    ///         `Reserve` commitment (#3379 B3 part 2c-3a), which names the
    ///         asset, `amount`, `borrowingId`, `loanId` and `kind` as passed
    ///         here; the vault checks it and widens the reserve's row under
    ///         it. With a Permit2 proof the vault pulls `amount` from the
    ///         wallet itself; otherwise the caller approves the Diamond for
    ///         exactly `amount` first.
    /// @return b The borrowing funded.
    function fundBorrowingReserve(
        uint256 borrowingId,
        uint256 loanId,
        uint8 kind,
        uint256 amount,
        LibVaultCommitmentTypes.VaultProof calldata proof
    ) external nonReentrant returns (uint256 b) {
        address asset;
        uint256 reserved;
        (b, asset, reserved) = _fundReserve(borrowingId, loanId, kind, amount, proof, false);
        emit BorrowingReserveFunded(b, msg.sender, kind, asset, amount, reserved);
    }

    /// @notice #4534 — place `amount` of the caller's own free vault balance
    ///         in a borrowing's COLLATERAL reserve, in place of a wallet
    ///         payment. Nothing moves: the amount stops being the owner's own
    ///         balance and is reserved for the borrowing in the vault where it
    ///         already lies. With {withdrawBorrowingReserve} this lets the
    ///         owner move an unused collateral reserve from one borrowing to
    ///         another in one signed batch, as their own act.
    ///         Name the borrowing, or a loan, as for {fundBorrowingReserve}.
    /// @dev    The rule of a reserve funded from the vault (VLT-166): only
    ///         what the owner could withdraw now pays (the depository ledger,
    ///         never above the balance free of every lien and reservation,
    ///         `LibOwnSpend`), a protected account pays only from its Ready
    ///         balance (VLT-321, VLT-333), and a locked account is refused, the wallet
    ///         funding staying open (VLT-422, VLT-423). The proof is the caller's own
    ///         `Reserve` commitment, as for the wallet entry; a Permit2 proof
    ///         would pull from the wallet, so it is refused here.
    ///         Refused while a loan the borrowing counts keeps its
    ///         collateral in another vault (VLT-166).
    ///         The PAYMENT reserve is not offered from the vault: a draw on
    ///         it pays the lender's side without the wait a repayment from the
    ///         vault takes (VLT-157), so funding it from the vault would carry
    ///         vault balance past that wait.
    /// @return b The borrowing funded.
    function fundCollateralReserveFromVault(
        uint256 borrowingId,
        uint256 loanId,
        uint256 amount,
        LibVaultCommitmentTypes.VaultProof calldata proof
    ) external nonReentrant returns (uint256 b) {
        if (proof.proof == LibVaultCommitmentTypes.PROOF_PERMIT) revert ReserveFromVaultTakesNoPermit();
        address asset;
        uint256 reserved;
        (b, asset, reserved) = _fundReserve(borrowingId, loanId, RESERVE_COLLATERAL, amount, proof, true);
        emit BorrowingReserveFundedFromVault(b, msg.sender, RESERVE_COLLATERAL, asset, amount, reserved);
    }

    /// @dev The one funding body: the checks every funding takes, where the
    ///      amount comes from (the wallet, or the owner's own vault balance),
    ///      the owner's `Reserve` commitment and the reservation. The caller
    ///      emits the event that names the source.
    function _fundReserve(
        uint256 borrowingId,
        uint256 loanId,
        uint8 kind,
        uint256 amount,
        LibVaultCommitmentTypes.VaultProof calldata proof,
        bool fromVault
    ) private returns (uint256 b, address asset, uint256 reserved) {
        LibPausable.requireNotPaused();
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibProtectedAccount.requireManager(msg.sender);
        if (amount == 0) revert LoanReserveZeroAmount();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.resolveOrOpen(s, borrowingId, loanId);
        LibVaipakam.Borrowing storage br = s.borrowings[b];
        if (br.owner != msg.sender) revert LibBorrowing.BorrowingNotOwner(b, msg.sender);
        asset = _reserveAsset(br, kind);
        // A basket borrowing's collateral reserve holds the leg its owner
        // named ({setReserveLeg}); until then it is not offered.
        if (asset == address(0) || (kind == RESERVE_COLLATERAL && !_collateralPriced(asset))) {
            revert LoanReserveNotOffered(b, kind);
        }
        // #3887 — not refused under the per-asset pause: posting to a
        // reserve only adds what pays the loans down or backs them.
        if (fromVault) {
            // #4534 — already in the vault: it leaves the owner's own
            // balance (refused above what they could withdraw, Ready only on
            // a protected account) and is reserved below. Nothing moves. A
            // locked account reserves nothing from its vault.
            LibReserveFromVault.spend(s, b, msg.sender, asset, amount);
        } else if (proof.proof != LibVaultCommitmentTypes.PROOF_PERMIT) {
            // Wallet -> the caller's own vault through the protocol
            // chokepoint, which records the tracked balance and refuses a
            // short arrival.
            LibFacet.crossFacetCall(
                abi.encodeCall(VaultFactoryFacet.vaultDepositERC20, (msg.sender, asset, amount)),
                IVaipakamErrors.VaultDepositFailed.selector
            );
        }
        LibVaultCommitment.open(
            msg.sender,
            LibVaultCommitmentTypes.KIND_RESERVE,
            abi.encode(proof.nonce, proof.deadline, asset, uint256(0), amount, borrowingId, loanId, kind),
            LibVaultLienTypes.RESERVE,
            LibVaultLienTypes.reserveRef(b, kind),
            proof
        );
        reserved = LibEncumbrance.lienBorrowingReserve(b, msg.sender, kind, amount);
    }

    /// @notice Take `amount` of `account`'s unused reserve of `kind` for
    ///         `borrowingId` back into `account`'s own free vault balance. The
    ///         caller must be the account's manager (its own wallet, or its
    ///         controller once a replacement retired it).
    /// @dev    Open whatever the loans' states: the reserve is the depositor's
    ///         own money, in the depositor's own vault, so it is released
    ///         there (payout rule, owner decision 2026-11-19): nothing reaches
    ///         a wallet here, and the account's ordinary Withdraw takes it
    ///         out. Tier-1 sanctions-gated. #3246 part 2 — a RECOVERED
    ///         account's standing instructions are dead and its owner key may
    ///         be lost, so anyone may return its unused reserve to the
    ///         account's own vault, where it stays free for the recovered
    ///         account's sweep to the recovery address.
    function withdrawBorrowingReserve(address account, uint256 borrowingId, uint8 kind, uint256 amount)
        external
        nonReentrant
    {
        LibPausable.requireNotPaused();
        if (!LibProtectedAccount.isRecovered(account)) {
            LibProtectedAccount.requireManager(account);
            LibVaipakam._assertNotSanctioned(msg.sender);
        }
        if (amount == 0) revert LoanReserveZeroAmount();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address asset = _reserveAsset(LibBorrowing.requireExists(s, borrowingId), kind);
        // Released from the reservation BEFORE the credit, so the policy's
        // guard sees it unencumbered.
        uint256 left = LibEncumbrance.unlienBorrowingReserve(borrowingId, account, kind, asset, amount);
        LibVaultOutflow.releaseOwn(
            account, LibVaultOutflow.ERC20, asset, 0, amount, borrowingId, OutflowReason.RESERVE_RELEASE
        );
        emit BorrowingReserveWithdrawn(borrowingId, account, kind, asset, amount, left);
    }

    // ─── Settings ────────────────────────────────────────────────────

    /// @notice #4537 A4 — name the leg asset a basket borrowing's collateral
    ///         reserve holds and its top-up adds to: one of the legs of the
    ///         borrowing's one basket loan. Name the borrowing, or the loan
    ///         (its borrowing; for a loan in none, one opened for it in the
    ///         same call), as {fundBorrowingReserve} and
    ///         {setStandingInstructions} do, so the owner names the leg in one
    ///         step. The caller manages the borrowing's owner. Refused while
    ///         the owner's collateral reserve for the borrowing holds
    ///         anything, so a reserve never holds two assets. Naming
    ///         another leg ends a refill rule signed for the one before
    ///         (#4534 step 3b). Raises the settings version.
    /// @return b The borrowing set.
    function setReserveLeg(uint256 borrowingId, uint256 loanId, address asset)
        external
        nonReentrant
        returns (uint256 b)
    {
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.resolveOrOpen(s, borrowingId, loanId);
        borrowingId = b;
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, borrowingId);
        if (br.collateralAsset != address(0)) revert ReserveLegInvalid(borrowingId, asset);
        uint256 reserved = s.borrowingCollateralReserve[borrowingId][br.owner];
        if (reserved != 0) revert ReserveLegInUse(borrowingId, reserved);
        uint256[] memory loans = LibBorrowing.countedLoans(s, borrowingId);
        if (loans.length != 1) revert BasketBorrowingOneLoan(borrowingId, 0);
        (bool found,) = LibLoanCollateral.legIndexOf(s.loans[loans[0]], asset);
        if (!found) revert ReserveLegInvalid(borrowingId, asset);
        // #4534 step 3b — a refill rule was signed for the leg it names: it
        // ends when the reserve is to hold another one.
        address before = br.reserveLegAsset;
        if (before != address(0) && before != asset) LibVaultLedger.endRefillRule(br.owner, borrowingId);
        br.reserveLegAsset = asset;
        emit ReserveLegSet(borrowingId, br.owner, msg.sender, asset, LibBorrowing.bumpVersion(br));
    }

    /// @notice Set a borrowing's standing instructions. Name the borrowing,
    ///         or a loan (its borrowing; for a loan in none, one opened for it
    ///         in the same call). The
    ///         caller manages the borrowing's owner.
    /// @dev    Each instruction is checked against every loan that counts in
    ///         the borrowing, and refused with the loan named where one could
    ///         not carry it (see {requireInstructionsCarriable}). Trigger and
    ///         target are checked against the governed bounds. Replaces any
    ///         earlier setting and raises the settings version. A flagged
    ///         caller or owner may set only the top-up: the interest payment
    ///         and the repayment at the due date let value leave the vault.
    /// @return b The borrowing set.
    function setStandingInstructions(uint256 borrowingId, uint256 loanId, InstructionInput calldata cfg)
        external
        nonReentrant
        returns (uint256 b)
    {
        LibPausable.requireNotPaused();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        b = LibBorrowing.resolveOrOpen(s, borrowingId, loanId);
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, b);
        // #3734 — setting a standing instruction is a standing commitment, so
        // it asks the Terms. #3864 — it asks the Terms part ALONE: a top-up,
        // an interest payment and a repayment at the due date all help a loan
        // end, so a closing network leaves this open (the one exception).
        LibTerms.requireCurrentTerms(msg.sender);
        LibVaipakam.BorrowerInstructions memory next = LibVaipakam.BorrowerInstructions({
            topUpTriggerHf: cfg.topUpTriggerHf,
            topUpTargetHf: cfg.topUpTriggerHf == 0 ? 0 : cfg.topUpTargetHf,
            payInterest: cfg.payInterest,
            repayAtDue: cfg.repayAtDue,
            repayLeadSeconds: cfg.repayAtDue ? cfg.repayLeadSeconds : 0
        });
        // A flagged wallet may not set an instruction whose run lets value
        // leave a vault: the interest payment and the repayment at the due
        // date pay the lender from the reserve. The top-up moves the reserve
        // into the loan's collateral inside the same vault, so it stays open.
        // An instruction already set still runs (the flagged borrower's own
        // repayment of its own loan), and clearing is always open.
        if (next.payInterest || next.repayAtDue) {
            LibVaipakam._assertNotSanctioned(msg.sender);
            LibVaipakam._assertNotSanctioned(br.owner);
        }
        if (next.topUpTriggerHf != 0) _checkTopUpBounds(next.topUpTriggerHf, next.topUpTargetHf);
        if (next.repayAtDue && next.repayLeadSeconds > LibVaipakam.STANDING_REPAY_LEAD_MAX) {
            revert RepayLeadTooLong(next.repayLeadSeconds, LibVaipakam.STANDING_REPAY_LEAD_MAX);
        }
        // One plan for the due date: the borrowing's renewal limits, live
        // or waiting out a protected delay.
        if (
            next.repayAtDue
                && (br.extendCaps.enabled || (br.extendCapsPendingAt != 0 && br.extendCapsPending.enabled))
        ) revert DueDatePlanExists(0);
        // #3752 — with the exit instruction set too, the top-up acts first.
        LibStandingInstructions.requireExitBelowTopUp(
            LibStandingInstructions.exitLevelOf(br), next.topUpTriggerHf, _cfgMargin(s)
        );
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        for (uint256 i; i < loans.length; ++i) {
            _requireCarriable(s, b, loans[i], next);
        }
        br.instructions = next;
        uint64 v = LibBorrowing.bumpVersion(br);
        emit StandingInstructionsSet(
            b,
            br.owner,
            msg.sender,
            next.topUpTriggerHf,
            next.topUpTargetHf,
            next.payInterest,
            next.repayAtDue,
            next.repayLeadSeconds,
            v
        );
    }

    /// @notice Clear a borrowing's standing instructions. Immediate. The
    ///         caller manages the borrowing's owner.
    function clearStandingInstructions(uint256 borrowingId) external {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireOwnerManager(s, borrowingId);
        delete br.instructions;
        uint64 v = LibBorrowing.bumpVersion(br);
        emit StandingInstructionsCleared(borrowingId, br.owner, msg.sender, v);
    }

    /// @notice Refuses, with the loan named, when `loanId` could not carry
    ///         `borrowingId`'s standing instructions: the one rule a set and
    ///         a gather (`BorrowingFacet`) both apply.
    function requireInstructionsCarriable(uint256 borrowingId, uint256 loanId) external view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        _requireCarriable(s, borrowingId, loanId, s.borrowings[borrowingId].instructions);
    }

    // ─── Executors (permissionless) ──────────────────────────────────

    /// @notice Instruction 1 over a borrowing: for each loan below the
    ///         trigger, lowest health factor first (ties to the lower loan
    ///         id), move from the collateral reserve the least that brings it
    ///         back to the target, or what is left of the reserve. A loan
    ///         tops up at most once per configured interval.
    function runCollateralTopUp(uint256 borrowingId) external {
        LibBorrowing.enterWalk();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireExists(s, borrowingId);
        if (br.instructions.topUpTriggerHf == 0) revert StandingInstructionNotSet(borrowingId, INSTRUCTION_TOP_UP);
        // #4534 step 3b — the refill under the owner's signed rule runs
        // first, sized to what the reserve's own balance lacks (VLT-167:
        // the reserve, then the refill, then the shared draw), so the
        // reserve's one pass below applies both.
        if (s.cfgReserveRefillEnabled) {
            LibFacet.crossFacetCall(abi.encodeCall(ReserveRefillFacet.refillStep, (borrowingId, msg.sender)), bytes4(0));
        }
        // The plan is the plan host's: the walk only carries it out, from
        // the reserve as it now stands.
        (Plan.TopUpItem[] memory items, Plan.WalkSkip[] memory skips) = abi.decode(
            LibFacet.crossFacetStaticCall(abi.encodeCall(Plan.previewReserveTopUp, (borrowingId)), bytes4(0)),
            (Plan.TopUpItem[], Plan.WalkSkip[])
        );
        // #4534 — nothing to run is decided over both steps of the walk: a
        // loan the reserve's plan leaves out (inside its top-up interval)
        // may still be one the shared top-up would draw into.
        if (items.length == 0 && skips.length == 0 && !_sharedMoves(s, borrowingId)) {
            revert NothingToRun(borrowingId, INSTRUCTION_TOP_UP);
        }
        for (uint256 i; i < skips.length; ++i) {
            _skip(skips[i].loanId, INSTRUCTION_TOP_UP, skips[i].reason, 0);
        }
        for (uint256 i; i < items.length; ++i) {
            (bool ok, bytes memory ret) = _attempt(
                abi.encodeCall(this.topUpLoan, (borrowingId, items[i].loanId, items[i].amount, items[i].healthFactor))
            );
            if (!ok) {
                _failed(items[i].loanId, INSTRUCTION_TOP_UP, ret);
            } else {
                uint8 why = abi.decode(ret, (uint8));
                if (why != 0) _skip(items[i].loanId, INSTRUCTION_TOP_UP, why, 0);
            }
        }
        // #4534 — the shared top-up (VLT-159) runs after the reserve's own
        // moves and re-reads each loan's need (VLT-167's order).
        if (s.cfgSharedTopUpEnabled) {
            LibFacet.crossFacetCall(abi.encodeCall(SharedTopUpFacet.drawShared, (borrowingId, msg.sender)), bytes4(0));
        }
        LibBorrowing.exitWalk();
    }

    /// @dev Whether the shared top-up (#4534, when switched on) would move
    ///      anything in `borrowingId` now: its own plan, read from its host.
    function _sharedMoves(LibVaipakam.Storage storage s, uint256 borrowingId) private view returns (bool) {
        if (!s.cfgSharedTopUpEnabled) return false;
        (SharedTopUpFacet.Move[] memory moves,) = abi.decode(
            LibFacet.crossFacetStaticCall(abi.encodeCall(SharedTopUpFacet.previewSharedTopUp, (borrowingId)), bytes4(0)),
            (SharedTopUpFacet.Move[], SharedTopUpFacet.Skip[])
        );
        return moves.length != 0;
    }

    /// @notice One loan's top-up. Self-only, run by {runCollateralTopUp} as
    ///         one attempt under the Diamond guard. A moved position is
    ///         consolidated into the owner's vault first; one that cannot be
    ///         returns {SKIP_NOT_CONSOLIDATED} with nothing moved.
    function topUpLoan(uint256 borrowingId, uint256 loanId, uint256 amount, uint256 hfBefore)
        external
        nonReentrant
        returns (uint8)
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = s.borrowings[borrowingId].owner;
        if (loan.borrower != holder) {
            LibFacet.crossFacetCall(
                abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
            );
            if (loan.borrower != holder) return SKIP_NOT_CONSOLIDATED;
        }
        s.loanRunState[loanId].lastTopUpAt = uint64(block.timestamp);
        if (LibLoanCollateral.isBasket(loan)) return _topUpBasketLeg(borrowingId, loanId, holder, amount, hfBefore);
        // The reserve leaves the encumbrance and joins the loan's collateral
        // lien, in the same vault: no tokens move.
        uint256 left = LibEncumbrance.unlienBorrowingReserve(
            borrowingId, holder, RESERVE_COLLATERAL, LibLoanCollateral.asset(loan), amount
        );
        LibLoanCollateral.add(loan, amount);
        LibFacet.crossFacetCall(abi.encodeCall(CollateralLienFacet.incrementCollateralLien, (loanId, amount)), bytes4(0));
        (, uint256 hfAfter) = _healthFactor(loanId);
        emit CollateralTopUpRun(
            loanId, borrowingId, holder, amount, LibLoanCollateral.amount(loan), hfBefore, hfAfter, left, msg.sender
        );
        return 0;
    }


    /// @dev #4537 A4 — one basket loan's top-up: the named leg's asset leaves
    ///      the borrowing's collateral reserve and joins that leg's record and
    ///      its lien (part B's `incrementBasketLegLien`), in the same vault: no
    ///      tokens move. Until part B routes the lien entry the self-call
    ///      reverts and the whole attempt unwinds (fail-closed).
    function _topUpBasketLeg(uint256 borrowingId, uint256 loanId, address holder, uint256 amount, uint256 hfBefore)
        private
        returns (uint8)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = s.borrowings[borrowingId].reserveLegAsset;
        (bool found, uint256 idx) = LibLoanCollateral.legIndexOf(loan, asset);
        if (!found) revert ReserveLegInvalid(borrowingId, asset);
        uint256 left = LibEncumbrance.unlienBorrowingReserve(borrowingId, holder, RESERVE_COLLATERAL, asset, amount);
        LibLoanCollateral.addToLeg(loan, idx, amount);
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.incrementBasketLegLien, (loanId, idx, amount)), bytes4(0));
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(IBasketHealth.basketHealthFactor, (loanId)));
        uint256 hfAfter = ok && ret.length >= 32 ? abi.decode(ret, (uint256)) : 0;
        emit BasketLegTopUpRun(
            loanId,
            borrowingId,
            holder,
            asset,
            idx,
            amount,
            LibLoanCollateral.legs(loan)[idx].amount,
            hfBefore,
            hfAfter,
            left,
            msg.sender
        );
        return 0;
    }

    /// @notice Instructions 2 and 3 over a borrowing, as ONE walk (the design's
    ///         one payment step): every payment that can run now, in the order
    ///         each fell due (interest at its period's end, a repayment at the
    ///         loan's due date), ties to the lower loan id and to interest
    ///         first. An interest payment may be made in part; a repayment is
    ///         whole or skipped with what is missing.
    function runPayments(uint256 borrowingId) external {
        LibBorrowing.enterWalk();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Borrowing storage br = LibBorrowing.requireExists(s, borrowingId);
        if (!br.instructions.payInterest && !br.instructions.repayAtDue) {
            revert StandingInstructionNotSet(borrowingId, INSTRUCTION_PAY_INTEREST);
        }
        (Plan.PaymentItem[] memory items, Plan.WalkSkip[] memory skips) = abi.decode(
            LibFacet.crossFacetStaticCall(abi.encodeCall(Plan.previewPayments, (borrowingId)), bytes4(0)),
            (Plan.PaymentItem[], Plan.WalkSkip[])
        );
        if (items.length == 0 && skips.length == 0) revert NothingToRun(borrowingId, INSTRUCTION_PAY_INTEREST);
        for (uint256 i; i < skips.length; ++i) {
            _skip(skips[i].loanId, skips[i].instruction, skips[i].reason, skips[i].missing);
        }
        address holder = br.owner;
        for (uint256 i; i < items.length; ++i) {
            Plan.PaymentItem memory it = items[i];
            if (it.kind == INSTRUCTION_PAY_INTEREST) {
                _payInterest(s, borrowingId, holder, it);
            } else {
                _payRepayment(s, borrowingId, holder, it);
            }
        }
        LibBorrowing.exitWalk();
    }


    /// @notice One interest payment: drawn from the owner's payment reserve
    ///         for the borrowing, booked once, and the periods it covers
    ///         closed (#3779).
    ///         Self-only, run by {runPayments} as one attempt under the
    ///         Diamond guard, so a delivery the token refuses undoes the whole
    ///         payment and the loan is skipped by name.
    function payInterestFromReserve(uint256 borrowingId, uint256 loanId, address holder, uint256 amount)
        external
        nonReentrant
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        _drawPayment(borrowingId, loanId, holder, loan.principalAsset, amount);
        // The one interest booking, shared with the periodic forced sale.
        (, uint256 settled) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    IInterestPaymentHost.bookInterestPayment,
                    (loanId, amount, amount, LibInterestPayment.SOURCE_PAYMENT_RESERVE, holder)
                ),
                bytes4(0)
            ),
            (uint256, uint256)
        );
        // The period is credited only with interest that arrived.
        if (settled != amount) revert IVaipakamErrors.TokenDeliveryShort(loan.principalAsset, amount, settled);
        // #3779 — the settled interest is the period's record: every period
        // that is over and now has nothing short closes inline, through the
        // one close rule.
        LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true);
    }

    /// @notice The reserve-paid legs of a due repayment: the borrowing's
    ///         payment reserve is released for exactly `treasuryShare +
    ///         lenderDue`, then the treasury share goes through the fee host
    ///         and the lender's due into the stored lender's vault, each
    ///         refused unless it all arrives. A refused leg parks in
    ///         `holder`'s vault under a lien, as after a hand repayment.
    /// @dev    Reached only by self-call from `RepayFacet.repayLoan` on the
    ///         reserve path, which computed both amounts and books the
    ///         repayment. The borrowing is the loan's: the walk bound the
    ///         repayment only to a loan that counts in it.
    /// @param  t     #3268 — the lender's due as a lender leg: its amount is
    ///               the due and its principal part what it repays.
    /// @param  basis The treasury share's fee basis (#3649 stage 3).
    /// @return lenderParked Whether the lender's due was parked.
    function payRepaymentFromReserve(
        LibVaipakam.LegTerms calldata t,
        address holder,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external returns (bool lenderParked) {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = t.loanId;
        address asset = t.asset;
        uint256 lenderDue = t.amount;
        // The reserve is reduced by the whole amount whatever happens next,
        // so a parked leg is never "unused reserve" its depositor could take.
        LibEncumbrance.unlienBorrowingReserve(
            s.borrowingOf[loanId], holder, RESERVE_PAYMENT, asset, treasuryShare + lenderDue
        );
        // #4211 (S5) — the proof that the lender's due draws the reserve's
        // lien, consumed by the outflow policy's guard on the delivery. The
        // treasury share names no loan and needs none.
        LibLienDraw.credit(holder, asset, lenderDue);
        bool treasuryParked;
        if (treasuryShare != 0) {
            (, treasuryParked) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        TreasuryParkFacet.treasuryShareOrPark, (FROM_VAULT, holder, asset, treasuryShare, basis)
                    ),
                    IVaipakamErrors.TreasuryTransferFailed.selector
                ),
                (uint256, bool)
            );
        }
        lenderParked = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.deliverLenderDueFromVaultOrPark, (t, holder)),
                IVaipakamErrors.VaultDepositFailed.selector
            ),
            (bool)
        );
        emit RepaymentLegsFromReserve(loanId, holder, treasuryShare, lenderDue, treasuryParked, lenderParked);
    }

    // ─── Views ───────────────────────────────────────────────────────

    /// @notice The governed bounds in force (defaults filled in).
    function getStandingInstructionConfig() external view returns (LibVaipakam.StandingInstructionConfig memory c) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        c = LibVaipakam.StandingInstructionConfig({
            triggerMinHf: _cfgTriggerMin(s),
            triggerMaxHf: _cfgTriggerMax(s),
            targetMaxHf: _cfgTargetMax(s),
            minMarginHf: _cfgMargin(s),
            topUpIntervalSeconds: uint32(_cfgInterval(s))
        });
    }

    // ─── Governance ──────────────────────────────────────────────────

    /// @notice Set the bounds for the top-up instruction, platform-wide.
    ///         Zero keeps a field's default.
    /// @dev    Outer bounds: triggers above 1.0, a target ceiling at most
    ///         3.0 and above the highest trigger by at least the margin, a
    ///         margin of 0.01 to 0.5, an interval of 5 minutes to 1 day.
    ///         Existing settings are not re-checked; the new bounds apply to
    ///         the next set.
    function setStandingInstructionConfig(LibVaipakam.StandingInstructionConfig calldata c)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.standingInstructionCfg = c;
        uint64 tMin = _cfgTriggerMin(s);
        uint64 tMax = _cfgTriggerMax(s);
        uint64 target = _cfgTargetMax(s);
        uint64 margin = _cfgMargin(s);
        uint256 interval = _cfgInterval(s);
        if (
            tMin <= LibVaipakam.STANDING_HF_FLOOR ||
            tMax < tMin ||
            margin < LibVaipakam.STANDING_MIN_MARGIN_FLOOR ||
            margin > LibVaipakam.STANDING_MIN_MARGIN_CEILING ||
            target > LibVaipakam.STANDING_TARGET_CEILING ||
            uint256(target) < uint256(tMax) + margin ||
            interval < LibVaipakam.STANDING_TOPUP_INTERVAL_MIN ||
            interval > LibVaipakam.STANDING_TOPUP_INTERVAL_MAX
        ) revert StandingInstructionConfigInvalid();
        emit StandingInstructionConfigSet(tMin, tMax, target, margin, uint32(interval));
    }

    // ─── Internals: the steps ────────────────────────────────────────

    function _payInterest(LibVaipakam.Storage storage s, uint256 b, address holder, Plan.PaymentItem memory it) private {
        LibVaipakam.Loan storage loan = s.loans[it.loanId];
        uint256 shortfall = LibPeriodicInterest.currentShortfall(loan);
        uint64 checkpoint = loan.lastPeriodicInterestSettledAt;
        (bool ok, bytes memory ret) =
            _attempt(abi.encodeCall(this.payInterestFromReserve, (b, it.loanId, holder, it.amount)));
        if (!ok) {
            _failed(it.loanId, INSTRUCTION_PAY_INTEREST, ret);
            return;
        }
        emit InterestPaidFromReserve(
            it.loanId,
            b,
            holder,
            it.amount,
            shortfall,
            loan.lastPeriodicInterestSettledAt != checkpoint,
            s.borrowingPaymentReserve[b][holder],
            msg.sender
        );
    }

    function _payRepayment(LibVaipakam.Storage storage s, uint256 b, address holder, Plan.PaymentItem memory it) private {
        // The ordinary repayment, bound to the owner's payment reserve as
        // payer; it draws exactly what it charges.
        LibRepaymentPayer.bind(it.loanId, holder, LibRepaymentPayer.FROM_RESERVE);
        (bool ok, bytes memory ret) = _attempt(abi.encodeWithSignature("repayLoan(uint256)", it.loanId));
        // A failed repayment never consumed the binding; clear it so nothing
        // later in this transaction can use it.
        LibRepaymentPayer.clear();
        if (!ok) {
            _failed(it.loanId, INSTRUCTION_REPAY_AT_DUE, ret);
            return;
        }
        emit DueRepaymentRun(it.loanId, b, holder, it.amount, s.borrowingPaymentReserve[b][holder], msg.sender);
    }

    /// @dev One loan's step as a self-call that unwinds alone. A step that
    ///      failed for want of gas reverts the walk ({StepOutOfGas}), so a
    ///      caller cannot turn a payable loan into a skip by starving it:
    ///      a named gas refusal from anywhere under the step (a price read,
    ///      a settlement leg's allowance), or a step that ran out and left
    ///      almost nothing of what it was given (`LibGasRefusal.starved`).
    ///      Any other failure, a distrusted price included, is the step's
    ///      own and is recorded as a skip.
    function _attempt(bytes memory data) private returns (bool ok, bytes memory ret) {
        uint256 given = gasleft();
        (ok, ret) = address(this).call(data);
        if (!ok && LibGasRefusal.starved(ret, given, STEP_GAS_MARGIN)) revert StepOutOfGas();
    }

    function _failed(uint256 loanId, uint8 instruction, bytes memory ret) private {
        bytes4 inner;
        if (ret.length >= 4) inner = bytes4(ret);
        emit StandingInstructionAttemptFailed(loanId, instruction, inner);
        _skip(loanId, instruction, SKIP_LEG_REFUSED, 0);
    }

    function _skip(uint256 loanId, uint8 instruction, uint8 reason, uint256 missing) private {
        emit StandingInstructionSkipped(loanId, instruction, reason, missing, msg.sender);
    }


    // ─── Internals: rules and reads ──────────────────────────────────

    /// @dev The one rule for whether `loanId` can carry `ins`: the top-up
    ///      needs a health factor (both legs liquid ERC-20s), the interest
    ///      payment a periodic cadence, and the due-date repayment no
    ///      automatic refinance limits on the loan (one plan for the due
    ///      date).
    function _requireCarriable(
        LibVaipakam.Storage storage s,
        uint256 b,
        uint256 loanId,
        LibVaipakam.BorrowerInstructions memory ins
    ) private view {
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (LibLoanCollateral.isBasket(loan)) {
            // #4537 C3c — the interest payment and the due-date repayment
            // have no basket run, so neither is set on a basket loan.
            if (ins.payInterest || ins.repayAtDue) revert LibLoanCollateral.BasketNotSupported(msg.sig);
            if (ins.topUpTriggerHf != 0) _requireBasketTopUpCarriable(s, b, loanId, loan);
            return;
        }
        if (
            ins.topUpTriggerHf != 0 &&
            (loan.collateralLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
                loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid ||
                LibLoanCollateral.assetType(loan) != LibVaipakam.AssetType.ERC20)
        ) revert StandingInstructionNotOffered(loanId, INSTRUCTION_TOP_UP);
        if (ins.payInterest && loan.periodicInterestCadence == LibVaipakam.PeriodicInterestCadence.None) {
            revert StandingInstructionNotOffered(loanId, INSTRUCTION_PAY_INTEREST);
        }
        if (ins.repayAtDue && LibStandingInstructions.refinancePlanLive(s, loan)) revert DueDatePlanExists(loanId);
    }


    /// @dev #4537 A4 (design ruling 2026-12-20, point 2) — the top-up on a
    ///      basket loan: the borrowing holds this loan alone (no other loan
    ///      joins it, and the shared draw and refill stay refused), its lent
    ///      asset is liquid for a health factor, and the reserve leg is named
    ///      and is one of this loan's legs.
    function _requireBasketTopUpCarriable(
        LibVaipakam.Storage storage s,
        uint256 b,
        uint256 loanId,
        LibVaipakam.Loan storage loan
    ) private view {
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        for (uint256 i; i < loans.length; ++i) {
            if (loans[i] != loanId) revert BasketBorrowingOneLoan(b, loanId);
        }
        if (loan.principalLiquidity != LibVaipakam.LiquidityStatus.Liquid) {
            revert StandingInstructionNotOffered(loanId, INSTRUCTION_TOP_UP);
        }
        address leg = s.borrowings[b].reserveLegAsset;
        if (leg == address(0)) revert ReserveLegNotSet(b);
        (bool found,) = LibLoanCollateral.legIndexOf(loan, leg);
        if (!found) revert ReserveLegInvalid(b, leg);
    }

    /// @dev What a reserve of `kind` holds: the lending asset (payment), the
    ///      pair's collateral asset (collateral), or on a basket borrowing the
    ///      leg its owner named (zero until named).
    function _reserveAsset(LibVaipakam.Borrowing storage br, uint8 kind) private view returns (address) {
        if (kind == RESERVE_PAYMENT) return br.lendingAsset;
        if (kind == RESERVE_COLLATERAL) {
            return LibBorrowing.collateralReserveAsset(br);
        }
        revert LibEncumbrance.LoanReserveKindUnknown(kind);
    }

    function _collateralPriced(address asset) private view returns (bool) {
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(abi.encodeCall(OracleFacet.checkLiquidity, (asset)));
        return ok && ret.length >= 32 &&
            abi.decode(ret, (LibVaipakam.LiquidityStatus)) == LibVaipakam.LiquidityStatus.Liquid;
    }

    function _healthFactor(uint256 loanId) private view returns (bool ok, uint256 hf) {
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(abi.encodeCall(RiskFacet.calculateHealthFactor, (loanId)));
        if (ok && ret.length >= 32) hf = abi.decode(ret, (uint256));
        else ok = false;
    }



    /// @dev The payment reserve's draw for an interest payment: released from
    ///      the reserve, then out of the owner's vault to the Diamond, refused
    ///      unless all of it arrives.
    function _drawPayment(uint256 b, uint256 loanId, address holder, address asset, uint256 amount) private {
        LibEncumbrance.unlienBorrowingReserve(b, holder, RESERVE_PAYMENT, asset, amount);
        // #4211 (S5) — the proof that this draw is the reserve's.
        LibLienDraw.credit(holder, asset, amount);
        // Paying interest stays open to a flagged owner, as repaying does.
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibSanctionedLock.beginMoveOut(s, holder);
        LibVaultOutflow.toDiamondExact(holder, asset, amount, loanId, OutflowReason.STANDING_INSTRUCTION);
        LibSanctionedLock.endMoveOut(s);
    }


    function _checkTopUpBounds(uint64 trigger, uint64 target) private view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (
            trigger < _cfgTriggerMin(s) ||
            trigger > _cfgTriggerMax(s) ||
            uint256(target) < uint256(trigger) + _cfgMargin(s) ||
            target > _cfgTargetMax(s)
        ) revert TopUpBoundsInvalid(trigger, target);
    }

    function _cfgTriggerMin(LibVaipakam.Storage storage s) private view returns (uint64 v) {
        v = s.standingInstructionCfg.triggerMinHf;
        if (v == 0) v = LibVaipakam.STANDING_TRIGGER_MIN_HF_DEFAULT;
    }

    function _cfgTriggerMax(LibVaipakam.Storage storage s) private view returns (uint64 v) {
        v = s.standingInstructionCfg.triggerMaxHf;
        if (v == 0) v = LibVaipakam.STANDING_TRIGGER_MAX_HF_DEFAULT;
    }

    function _cfgTargetMax(LibVaipakam.Storage storage s) private view returns (uint64) {
        return LibStandingInstructions.cfgTargetMax(s);
    }

    function _cfgMargin(LibVaipakam.Storage storage s) private view returns (uint64) {
        return LibStandingInstructions.cfgMargin(s);
    }

    function _cfgInterval(LibVaipakam.Storage storage s) private view returns (uint256) {
        return LibStandingInstructions.cfgInterval(s);
    }
}
