// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLimit} from "./LibVaultLimit.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibDepositoryLedger} from "./LibDepositoryLedger.sol";
import {LibReadyBalance} from "./LibReadyBalance.sol";
import {LibVaultOutflow} from "./LibVaultOutflow.sol";
import {LibOutflowLimiter} from "./LibOutflowLimiter.sol";
import {LibOutflowRule} from "./LibOutflowRule.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";

/**
 * @title  LibVaultWithdraw
 * @author Vaipakam Developer Team
 * @notice THE one Withdraw (payout rule, owner decision 2026-11-19,
 *         PayoutDestinationRuleDesign.md §4.5): the only step that moves an
 *         account's own asset from its vault to a wallet. Everything a loan,
 *         an offer or a claim owes a party is paid into that party's vault as
 *         free balance; this is how it leaves. Its entries are
 *         `VaultDepositoryFacet.withdrawFromVault`, its batch form
 *         `withdrawCredited`, the VPFI exit
 *         `VPFIDiscountFacet.withdrawVPFIFromVault`, and the lending balance's
 *         `LendingBalanceFacet.withdrawLendingBalance`, which frees the amount
 *         first. `check-wallet-payouts.mjs` refuses any other
 *         caller of the wallet-paying outflow doors.
 * @dev    Bounded by {withdrawableNow}: the depository holding, never more
 *         than the free holding (tracked minus liens minus the protected
 *         earmark), less a protected account's Ready balance. Without
 *         protected mode the asset is paid at once to the account's own
 *         wallet; with it, the payout is queued behind the delay.
 */
library LibVaultWithdraw {
    /// @notice A zero amount.
    error AmountZero();
    /// @dev #3205 part 2 — without protected mode a withdrawal pays only the
    ///      account's own wallet.
    error RecipientNotOwnWallet(address account, address recipient);
    /// @notice The least that has to arrive must be between `lowest` and
    ///         `highest`: from nothing to the whole amount for a token, and
    ///         the whole amount for an NFT, which moves whole or not at all.
    error LeastArrivesOutOfRange(uint256 leastArrives, uint256 lowest, uint256 highest);

    /// @notice Same declaration as `VaultDepositoryFacet.VaultWithdrawRequested`
    ///         (one topic hash, whichever entry emits it).
    event VaultWithdrawRequested(
        address indexed account,
        address indexed asset,
        uint8 kind,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        bool queued
    );

    /// @notice What `user` may withdraw of `asset` / `tokenId` now.
    function withdrawableNow(address user, uint8 kind, address asset, uint256 tokenId)
        internal
        view
        returns (uint256)
    {
        bool erc20 = kind == uint8(LibVaipakam.AssetType.ERC20);
        if (erc20) tokenId = 0;
        uint256 own = LibDepositoryLedger.withdrawable(
            user, asset, tokenId, LibEncumbrance.vaultFree(user, erc20, asset, tokenId)
        );
        // #3344 — Ready never pays a wallet: a protected account's Ready
        // balance leaves only after it is released back to Protected. It is
        // part of the account's own money, so it comes off that, never off
        // free balance that rests in the vault for somebody else.
        if (erc20 && LibProtectedAccount.isProtected(user)) {
            uint256 ready = LibReadyBalance.spendableViaHost(user, asset);
            return own > ready ? own - ready : 0;
        }
        return own;
    }

    /**
     * @notice Withdraw `amount` of `account`'s own `asset` to `recipient`.
     * @dev    `kind` and `tokenId` are already normalised by the entry. Paid
     *         during a pause once the escape opens, for every owner
     *         ({LibProtectedAccount.requireLiveOrEscape}); the escape pays a
     *         recovery address in force, which `recipient` must then name
     *         ({LibProtectedAccount.requirePayee}). A protected account may ask in a
     *         pause before that: its payout is queued. The ledger is debited when the withdrawal is asked
     *         for, paid or queued; a cancelled queued payout is credited back.
     *
     *         `leastArrives` is the least of `amount` that has to reach the
     *         payee: at most `amount`, and all of it for an NFT, which moves
     *         whole or not at all. When less arrives, the payment and all that
     *         came with it is refused (`TokenDeliveryShort`). A queued
     *         withdrawal keeps the figure for its release. A recovery address
     *         is paid what arrives, whatever the figure.
     * @return queuedId The pending payout id, or zero when paid at once.
     */
    function withdraw(
        address account,
        uint8 kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient,
        uint256 leastArrives
    ) internal returns (uint256 queuedId) {
        // A protected account's withdrawal is queued, which moves nothing, so
        // it may be asked in a pause (VLT-502); anyone else's pays at once and
        // waits for the escape to open.
        bool protectedMode = LibProtectedAccount.isProtected(account);
        bool escaping = protectedMode ? LibProtectedAccount.escapeOpen() : LibProtectedAccount.requireLiveOrEscape();
        LibProtectedAccount.requireManager(account);
        // A locked vault pays nothing out, in the escape too (VLT-422).
        if (LibProtectedAccount.core(account).locked) revert LibProtectedAccount.ProtectedVaultLocked(account);
        address recovery = LibProtectedAccount.requirePayee(account, recipient, escaping);
        if (recovery != address(0)) {
            // The recovery address is the one paid (below): the owner is read
            // on its own listing, as every other escape reads it.
            LibVaipakam.assertOwnerOwnListingClear(msg.sender, false);
            LibVaipakam.assertRecipientNotBarred(recovery);
        } else {
            // Funds out to a caller-chosen address: the sender and the
            // recipient are both screened, whether it is paid now or queued
            // (a queued payout is screened again at release).
            LibVaipakam.assertRecipientNotBarred(msg.sender);
            if (recipient != msg.sender) LibVaipakam.assertRecipientNotBarred(recipient);
        }
        if (amount == 0) revert AmountZero();
        {
            uint256 lowest = kind == uint8(LibVaipakam.AssetType.ERC20) ? 0 : amount;
            if (leastArrives < lowest || leastArrives > amount) {
                revert LeastArrivesOutOfRange(leastArrives, lowest, amount);
            }
        }
        {
            uint256 free = withdrawableNow(account, kind, asset, tokenId);
            if (amount > free) revert LibProtectedAccount.AmountExceedsFree(amount, free);
        }
        LibDepositoryLedger.debit(account, asset, tokenId, amount);
        // VLT-091 — during the escape, a recovery address in force (an
        // account that set one keeps it with protected mode off too) is the
        // one paid, at once; `recipient` named it.
        if (recovery != address(0)) {
            // #3206 — the escape never waits for the withdrawal limit; it is
            // counted.
            LibOutflowLimiter.hookWithdraw(account, kind, asset, tokenId, amount, recovery, false, true);
            LibVaultOutflow.toRecovery(account, kind, asset, tokenId, amount, OutflowReason.ESCAPE);
            emit VaultWithdrawRequested(account, asset, kind, tokenId, amount, recovery, false);
            return 0;
        }
        // #3206 — the withdrawal limit. A protected account's withdrawal is
        // queued in any case and waits the later of its own delay and the
        // limit's; anyone else's waits only when the limit holds it. Either
        // way a waiting withdrawal is queued whole, never refused for the
        // limit (a full queue still refuses, TooManyPendingRows).
        if (!protectedMode && recipient != account) revert RecipientNotOwnWallet(account, recipient);
        // A queued one is reserved here and counted once, by its release, in
        // the escape too. An escape paid now is counted now. The escape never
        // waits for the limit (VLT-093): asked there, a protected account's
        // payout waits its own delay alone.
        // #4230 — the vault's own line is asked first: where it would hold the
        // payment, the withdrawal is queued as one the platform's line holds
        // is, in the escape too (the vault opens its escape by the pause
        // record's own time).
        (uint8 atVault,, uint64 vaultDelay) = LibVaultLimit.verdict(account, kind, asset, amount, recipient);
        bool queued = protectedMode || atVault != LibOutflowRule.REASON_NONE;
        LibOutflowLimiter.Hold memory hold = LibOutflowLimiter.hookWithdraw(
            account, kind, asset, tokenId, amount, recipient, queued, escaping && !queued
        );
        if (hold.reason == LibOutflowRule.REASON_NONE) hold.reason = atVault;
        if (escaping) hold.delay = 0;
        if (vaultDelay > hold.delay) hold.delay = vaultDelay;
        if (queued || hold.reason != LibOutflowRule.REASON_NONE) {
            queuedId = LibProtectedAccount.queuePayout(
                account, kind, asset, tokenId, amount, recipient, hold, leastArrives
            );
            emit VaultWithdrawRequested(account, asset, kind, tokenId, amount, recipient, true);
            return queuedId;
        }
        LibVaultOutflow.toOwner(account, kind, asset, tokenId, amount, leastArrives, OutflowReason.WITHDRAW);
        emit VaultWithdrawRequested(account, asset, kind, tokenId, amount, recipient, false);
    }
}
