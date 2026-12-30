// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {MarketLedgerFacet} from "./MarketLedgerFacet.sol";
import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {LibIntentTerms} from "../libraries/LibIntentTerms.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";
import {OutflowLimitViewFacet} from "./OutflowLimitViewFacet.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibVaultWithdraw} from "../libraries/LibVaultWithdraw.sol";
import {LibBasketSlot} from "../libraries/LibBasketSlot.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibLendingBalance} from "../libraries/LibLendingBalance.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {LibVaultCommitment} from "../libraries/LibVaultCommitment.sol";
import {LibVaultCommitmentTypes} from "../vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienTypes} from "../vault/LibVaultLienTypes.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondPausable, LibPausable} from "../libraries/LibPausable.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/**
 * @title  LendingBalanceFacet
 * @author Vaipakam Developer Team
 * @notice #3811 (LendingBalanceDesign §3.2) — a lender's one lending balance
 *         per lending asset: an amount in the lender's own vault, under one
 *         lien, that only the lender's Auto-lend slots on that asset may lend.
 *         A slot holds terms, never money; every slot of the owner on the
 *         asset draws on the same balance, and the first fill is served.
 *         This facet adds to and withdraws from the balance and reads it.
 * @dev    The balance is written only by `LibEncumbrance`'s two writers, which
 *         also move the asset's Set aside total and keep the keeper feed of
 *         funded balances. Every change made here reconciles the ledger on its
 *         host (`MarketLedgerFacet.syncBalance`) in the same step. Fills,
 *         takeovers, the roll of a repaid loan and the re-commit of held
 *         payments move the balance on their own routes.
 */
contract LendingBalanceFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl {
    /// @notice #3934 (K3) — a slot's "lend again what comes back" was set by
    ///         its owner. `enabled` is the owner's choice. The value in effect
    ///         is derived, never stored on its own: the owner's setting where
    ///         one was made, else on exactly when the slot has no end date
    ///         (`lendUntil` 0, carried by `LenderIntentSet`), so a change of
    ///         end date moves the default without an event of this kind. A
    ///         cancel clears the choice, and `LenderIntentCancelled` records
    ///         that return to the default.
    /// @custom:event-category state-change/consent
    event RelendReturnsSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        bool enabled
    );

    /// @notice #3811 — the effective limits on a lender's active slots per
    ///         lending asset after a change.
    event LendingSlotLimitsSet(uint256 maxSlots, uint256 maxClosingDays);

    using EnumerableSet for EnumerableSet.AddressSet;

    /// @notice `owner` added `amount` to its lending balance in
    ///         `lendingAsset`: `fromWallet` of it came from the wallet, the
    ///         rest was already free in the owner's vault.
    /// @custom:event-category state-change/lending-balance
    event LendingBalanceAdded(
        address indexed owner,
        address indexed lendingAsset,
        uint256 amount,
        uint256 fromWallet,
        uint256 newBalance
    );

    /// @notice `amount` of `owner`'s lending balance in `lendingAsset` left
    ///         the balance, with what became of it (`outcome`) and the queued
    ///         payout's id where it waits (`payoutId`, else 0). The payment
    ///         itself, with the wallet paid, is the one Withdraw's
    ///         `VaultWithdrawRequested` and the vault's own outflow event.
    ///         `by` = whoever ran the step.
    /// @custom:event-category state-change/lending-balance
    event LendingBalanceWithdrawn(
        address indexed owner,
        address indexed lendingAsset,
        address indexed by,
        uint256 amount,
        uint256 newBalance,
        LendingWithdrawal outcome,
        uint256 payoutId
    );

    /// @notice What a withdrawal of the lending balance did with the amount:
    ///         paid it at once, queued it as a payout that waits, or left it
    ///         free in the account's own vault (a locked or recovered account).
    enum LendingWithdrawal {
        Paid,
        Queued,
        KeptInVault
    }

    /// @notice A zero amount or a zero asset.
    error LendingBalanceInvalidAmount();

    // ─── Add ──────────────────────────────────────────────────────────────

    /// @notice Add `amount` to the caller's lending balance in
    ///         `lendingAsset`, under the caller's own `LendingBalance`
    ///         commitment (#3379 B3 part 2c-3a), which its vault checks and
    ///         widens the balance's row under: `proof` is the commitment's
    ///         nonce, deadline and proof (an authorize earlier in the
    ///         transaction, or a signature in the vault's domain, or a
    ///         Permit2 witness transfer). With a Permit2 proof the vault pulls
    ///         the whole amount from the wallet itself. Otherwise free balance
    ///         already in the caller's vault is taken first (for a protected
    ///         account, only its Ready balance), then one transfer from the
    ///         wallet for the rest, on the caller's approval of the Diamond.
    ///         The renewal terms (in the commitment): `renewCeiling`, the most
    ///         the amount set aside plus what its loans still owe may reach by
    ///         keeper renewals of what those loans return (0 = none; the owner
    ///         types it, the app never fills it in); `renewInterest`, whether
    ///         returned interest may be renewed too; `renewUntil`, when
    ///         renewals end. The terms are recorded with the balance; no
    ///         renewal is checked against them yet (#4900). No slot has to
    ///         exist first: the money is set aside to lend, and a slot lends
    ///         it.
    /// @dev    Tier-1: the caller is unflagged, may open new commitments and
    ///         is current on the Terms on an open network (#3864), and the lending asset is not paused. A
    ///         collateral asset's pause is a matter for the slot and the fill.
    function addLendingBalance(
        address lendingAsset,
        uint256 amount,
        uint256 renewCeiling,
        bool renewInterest,
        uint64 renewUntil,
        LibVaultCommitmentTypes.VaultProof calldata proof
    ) external nonReentrant whenNotPaused {
        LibVaipakam.assertMayOpenScreen(msg.sender);
        LibProtectedAccount.requireCanOpen(msg.sender);
        LibTerms.requireMayOpen(msg.sender); // #3734 / #3864
        if (amount == 0 || lendingAsset == address(0)) revert LendingBalanceInvalidAmount();
        LibFacet.requireAssetNotPaused(lendingAsset);
        // Asked here as well as on the deposit: free vault balance is drawn
        // first, and token #0 of a held collection shares an ERC-20's key.
        LibAssetKind.requireFungible(lendingAsset);
        uint256 fromWallet = proof.proof == LibVaultCommitmentTypes.PROOF_PERMIT
            ? amount
            : _fund(msg.sender, lendingAsset, amount);
        LibVaultCommitment.open(
            msg.sender,
            LibVaultCommitmentTypes.KIND_LENDING_BALANCE,
            abi.encode(
                proof.nonce,
                proof.deadline,
                lendingAsset,
                uint256(0),
                amount,
                renewCeiling,
                renewInterest,
                renewUntil
            ),
            LibVaultLienTypes.LENDING_MANDATE,
            uint256(uint160(lendingAsset)),
            proof
        );
        LibEncumbrance.lienLendingBalance(msg.sender, lendingAsset, amount, 0, false);
        _syncLedger(msg.sender, lendingAsset);
        emit LendingBalanceAdded(
            msg.sender, lendingAsset, amount, fromWallet, LibVaipakam.storageSlot().lendingBalance[msg.sender][lendingAsset]
        );
    }

    // ─── Withdraw ─────────────────────────────────────────────────────────

    /// @notice Withdraw `amount` of `account`'s lending balance in
    ///         `lendingAsset`, open at all times whatever the state of the
    ///         slots or the switches. The amount leaves the balance and then
    ///         goes through the one Withdraw every other asset of the account
    ///         uses ({LibVaultWithdraw.withdraw}): paid now, or waiting as a
    ///         queued payout where a protected account's delay or the
    ///         platform's withdrawal limit makes it wait. A locked or a
    ///         recovered account's amount stays in its own vault as free
    ///         balance.
    /// @dev    Called by the account's manager. A RECOVERED account's slots can
    ///         never fill again and its key may be lost, so anyone may run it:
    ///         nothing leaves its vault here, and the recovered account's
    ///         sweep moves it (#3246 part 2). Reverts
    ///         `LendingBalanceInsufficient` past the balance. Open during a
    ///         manual pause once the escape has opened, paying a recovery
    ///         address in force, by the one Withdraw's own rule.
    /// @param  recipient Who is paid where the amount leaves the vault: the
    ///         caller's own wallet, or the recovery address in force during
    ///         the escape. Not read where the amount stays in the vault.
    /// @param  leastArrives The least of `amount` that has to reach the
    ///         recipient, at most `amount`; less refuses the withdrawal. Not
    ///         read where the amount stays in the vault.
    /// @return outcome  What happened to the amount.
    /// @return payoutId The queued payout's id when it waits, else 0.
    function withdrawLendingBalance(
        address account,
        address lendingAsset,
        uint256 amount,
        address recipient,
        uint256 leastArrives
    ) external nonReentrant returns (LendingWithdrawal outcome, uint256 payoutId) {
        if (amount == 0) revert LendingBalanceInvalidAmount();
        bool kept = _staysInVault(account);
        LibEncumbrance.unlienLendingBalance(account, lendingAsset, amount);
        // Freeing the amount pays nobody: it stays in the account's own,
        // existing vault. Who is screened, and how, is the withdrawal's own
        // question (in {_staysInVault} for the kept case, in
        // {LibVaultWithdraw.withdraw} for the rest), so resolving the vault
        // asks nothing of its own.
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibSanctionedLock.beginMoveOut(s, account);
        LibVaultOutflow.releaseOwn(
            account, LibVaultOutflow.ERC20, lendingAsset, 0, amount, 0, OutflowReason.WITHDRAW
        );
        LibSanctionedLock.endMoveOut(s);
        if (kept) {
            outcome = LendingWithdrawal.KeptInVault;
        } else {
            payoutId = LibVaultWithdraw.withdraw(
                account, LibVaultOutflow.ERC20, lendingAsset, 0, amount, recipient, leastArrives
            );
            if (payoutId != 0) outcome = LendingWithdrawal.Queued;
        }
        _syncLedger(account, lendingAsset);
        emit LendingBalanceWithdrawn(
            account,
            lendingAsset,
            msg.sender,
            amount,
            s.lendingBalance[account][lendingAsset],
            outcome,
            payoutId
        );
    }

    /// @notice How much of `account`'s lending balance in `lendingAsset`
    ///         {withdrawLendingBalance} would pay at once now; a larger amount
    ///         waits whole as a queued payout, or stays in the vault of a
    ///         locked or recovered account. 0 while a pause still refuses
    ///         every withdrawal. It says nothing about who may call or about
    ///         the sanctions screens.
    function lendingBalancePayableNow(address account, address lendingAsset) external view returns (uint256) {
        uint256 balance = LibVaipakam.storageSlot().lendingBalance[account][lendingAsset];
        (address recovery, bool recovered) = LibProtectedAccount.recoveryOf(account);
        if (balance == 0 || recovered) return 0;
        bool escaping = LibPausable.paused();
        if (escaping && !LibProtectedAccount.escapeOpen()) return 0;
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        // A locked account's amount only comes free in its vault, in the
        // escape too (VLT-422).
        if (c.locked) return 0;
        // The escape pays a recovery address in force, or an account without
        // protected mode, at once; it never waits for the limit.
        if (escaping && recovery != address(0)) return balance;
        if (LibProtectedAccount.governs(c)) return 0;
        return escaping ? balance : OutflowLimitViewFacet(address(this)).payableNow(account, lendingAsset, balance);
    }

    /// @dev Whether a withdrawal of `account`'s lending balance only frees the
    ///      amount in its vault: a recovered account (anyone may run it), or a
    ///      locked one, which pays nobody in the escape either. The kept
    ///      case never reaches the one Withdraw, so it asks the pause, the
    ///      manager and the sender's screen here.
    function _staysInVault(address account) private view returns (bool) {
        LibProtectedAccount.requireLiveOrEscape();
        (, bool recovered) = LibProtectedAccount.recoveryOf(account);
        if (recovered) return true;
        LibProtectedAccount.requireManager(account);
        if (!LibProtectedAccount.core(account).locked) return false;
        LibVaipakam.assertRecipientNotBarred(msg.sender);
        return true;
    }

    /// @notice #3934 (K3) — set the caller's live slot's "lend again what comes
    ///         back": on, anyone may run the roll ({rollIntentLoan}) and the
    ///         re-commit ({recommitHeldToIntent}) for the slot's loans; off,
    ///         only the owner may, and what comes back stays free in the
    ///         owner's lending balance. Unset, a slot with no end date lends
    ///         again and one with an end date does not
    ///         ({LibIntentTerms.relendOn}). Kept across {setLenderIntent};
    ///         cleared by {cancelLenderIntent}.
    /// @dev Moved here from LenderIntentFacet (EIP-170): the setting decides
    ///      whether what a slot's loan returns to this balance is lent again.
    function setRelendReturns(address lendingAsset, address collateralAsset, uint8 slot, bool enabled)
        external
        nonReentrant
        whenNotPaused
    {
        LibBasketSlot.requirePairKey(collateralAsset);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.lenderIntent[msg.sender][lendingAsset][collateralAsset][slot].active) revert LenderIntentFacet.LenderIntentNotActive();
        // PLT-065 — turning it on lets anyone lend again what comes back, a
        // wider standing commitment, so it asks the strict screen; turning it
        // off narrows the slot and takes the fail-open one. An explicit "on"
        // is widening even where the unset default was already on: it holds
        // across a later change of the slot's end date.
        LibTerms.requireSettingForOpening(msg.sender, enabled);
        s.relendReturns[msg.sender][lendingAsset][collateralAsset][slot] =
            enabled ? LibIntentTerms.RELEND_ON : LibIntentTerms.RELEND_OFF;
        emit RelendReturnsSet(msg.sender, lendingAsset, collateralAsset, slot, enabled);
    }

    /// @notice #3811 — set the two governed limits on a lender's active slots
    ///         on one lending asset: at most `maxSlots` across all pairs
    ///         (8–32, default 16) and closing on at most `maxClosingDays`
    ///         distinct days (2–4, default 4; every day is paid for by each
    ///         repay, fill and liquidation of the lender's slot loans). 0
    ///         restores a default. A lowered limit binds the next setting of
    ///         a slot; slots already active stay as they are.
    /// @dev Moved here from LenderIntentFacet (EIP-170); the limits are
    ///      `LibLendingBalance`'s, read on every slot this balance serves.
    function setLendingSlotLimits(uint8 maxSlots, uint8 maxClosingDays)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            maxSlots != 0
                && (maxSlots < LibLendingBalance.MIN_MAX_SLOTS_PER_ASSET
                    || maxSlots > LibLendingBalance.MAX_MAX_SLOTS_PER_ASSET)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("maxSlotsPerAsset"),
                maxSlots,
                LibLendingBalance.MIN_MAX_SLOTS_PER_ASSET,
                LibLendingBalance.MAX_MAX_SLOTS_PER_ASSET
            );
        }
        if (
            maxClosingDays != 0
                && (maxClosingDays < LibLendingBalance.MIN_MAX_CLOSING_DAYS
                    || maxClosingDays > LibLendingBalance.MAX_MAX_CLOSING_DAYS)
        ) {
            revert IVaipakamErrors.ParameterOutOfRange(
                // forge-lint: disable-next-line(unsafe-typecast)
                bytes32("maxClosingDays"),
                maxClosingDays,
                LibLendingBalance.MIN_MAX_CLOSING_DAYS,
                LibLendingBalance.MAX_MAX_CLOSING_DAYS
            );
        }
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.cfgMaxSlotsPerAsset = maxSlots;
        s.cfgMaxClosingDays = maxClosingDays;
        emit LendingSlotLimitsSet(LibLendingBalance.maxSlotsPerAsset(), LibLendingBalance.maxClosingDays());
    }

    /// @notice #3811 — the effective limits of {setLendingSlotLimits}.
    function getLendingSlotLimits() external view returns (uint256 maxSlots, uint256 maxClosingDays) {
        return (LibLendingBalance.maxSlotsPerAsset(), LibLendingBalance.maxClosingDays());
    }

    // ─── Views ────────────────────────────────────────────────────────────

    /// @notice `owner`'s lending balance in `lendingAsset`.
    function getLendingBalance(address owner, address lendingAsset) external view returns (uint256) {
        return LibVaipakam.storageSlot().lendingBalance[owner][lendingAsset];
    }

    /// @notice #4163 — how long `owner`'s lending balance in `lendingAsset`
    ///         has waited to lend: the weighted average of the arrival times
    ///         of the money in it (rounded up), unix seconds; 0 when it was
    ///         never funded. Money that arrives moves it forward in
    ///         proportion; a draw or a withdrawal leaves it as it is. A fill
    ///         states the later of this and its slot's terms time
    ///         (`LibLendingBalance.SlotFillWaitingSince`).
    function getLendingWaitingSince(address owner, address lendingAsset) external view returns (uint64) {
        return LibVaipakam.storageSlot().lendingWaitingSince[owner][lendingAsset];
    }

    /// @notice #4163 — the waiting-since time a fill from `owner`'s slot
    ///         `slot` on (`lendingAsset`, `collateralAsset`) would state now:
    ///         the later of the lending balance's waiting-since
    ///         ({getLendingWaitingSince}) and the slot's terms time, so a slot
    ///         whose terms changed waits from that change. The same rule
    ///         `SlotFillWaitingSince` reports at a fill, read from the one
    ///         place it lives. Unix seconds; 0 when neither was ever set. It
    ///         does not say whether the slot is live or funded.
    function getSlotWaitingSince(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (uint64)
    {
        return LibLendingBalance.fillWaitingSince(owner, lendingAsset, collateralAsset, slot);
    }

    /// @notice A page of the lending assets on which `owner` has a balance
    ///         or an active slot, with the balance and the number of active
    ///         slots on each.
    /// @return assets      The assets of the page.
    /// @return balances    The balance in each.
    /// @return activeSlots The number of the owner's active slots on each.
    /// @return total       How many assets the owner has in all.
    function getOwnerLendingAssets(address owner, uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory assets, uint256[] memory balances, uint256[] memory activeSlots, uint256 total)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        EnumerableSet.AddressSet storage set = s.ownerLendingAssets[owner];
        total = set.length();
        uint256 end = offset >= total ? offset : (limit > total - offset ? total : offset + limit);
        uint256 n = end - offset;
        assets = new address[](n);
        balances = new uint256[](n);
        activeSlots = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            address a = set.at(offset + i);
            assets[i] = a;
            balances[i] = s.lendingBalance[owner][a];
            activeSlots[i] = s.assetSlotKeys[owner][a].length;
        }
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev Make `amount` free in `owner`'s vault: free vault balance first
    ///      (only what the owner may spend at once: all free balance, or a
    ///      protected account's Ready balance, drawn from the depository
    ///      ledger and Ready so neither is counted twice), then one deposit
    ///      of the rest from the wallet. Returns the deposit.
    function _fund(address owner, address asset, uint256 amount) private returns (uint256 fromWallet) {
        uint256 free = LibEncumbrance.freeBalance(owner, asset, 0, LibVaipakam.trackedHolding(owner, asset, 0));
        uint256 usable = LibReadyBalance.spendableViaHost(owner, asset);
        if (usable > free) usable = free;
        uint256 fromVault = usable >= amount ? amount : usable;
        LibDepositoryLedger.debit(owner, asset, 0, fromVault);
        LibReadyBalance.spendViaHost(owner, asset, fromVault);
        if (fromVault == amount) return 0;
        fromWallet = amount - fromVault;
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(VaultFactoryFacet.vaultDepositERC20.selector, owner, asset, fromWallet),
            IVaipakamErrors.VaultDepositFailed.selector
        );
    }

    /// @notice #3379 B3 part 2c-3b — renew, into `owner`'s lending balance in
    ///         `lendingAsset`, `amount` that the loan `loanId` returned (a
    ///         roll, `closes`, or a re-commit of a payment held while it
    ///         runs). The owner's vault widens its row itself, only for a loan
    ///         that row funded and within the renewal terms the owner signed
    ///         (`VaultLedger.lienRenew`); a refusal reverts with the vault's
    ///         reason. Returns what was set aside: `amount`, or only its
    ///         principal where the owner's terms do not renew interest; the
    ///         interest then stays in the owner's vault, credited to them as
    ///         theirs to withdraw. The one host of a renewal, so the facets that run one
    ///         carry a self-call, not the body.
    /// @dev    Diamond-internal: `LenderIntentFacet.rollIntentLoan` and
    ///         `recommitHeldToIntent`, which check the loan, the slot and the
    ///         runner first and reconcile the ledger after.
    function renewFromLoan(address owner, address lendingAsset, uint256 loanId, uint256 amount, bool closes)
        external
        returns (uint256 setAside)
    {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
        setAside = LibEncumbrance.lienLendingBalance(owner, lendingAsset, amount, loanId, closes);
        // What the owner's terms leave out of the renewal is theirs outright,
        // as a claim of it would be: theirs to withdraw or spend.
        LibDepositoryLedger.credit(owner, lendingAsset, 0, amount - setAside);
    }

    /// @notice A Diamond-internal entry reached from outside the Diamond.
    error OnlyDiamondInternal();

    /// @dev The owner's share of Available, on the ledger's one host.
    function _syncLedger(address owner, address lendingAsset) private {
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(MarketLedgerFacet.syncBalance.selector, owner, lendingAsset),
            IVaipakamErrors.CrossFacetCallFailed.selector
        );
    }
}
