// src/libraries/LibHolderStepGuard.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";

/**
 * @title  LibHolderStepGuard
 * @notice #4211 — the ONE rule for a step at a loan's borrower side holder's
 *         own choice that pays the lender's side from a vault: from its free
 *         balance (a repayment from the vault, a renewal's charge beyond its
 *         reserve) or by selling the loan's collateral (swap-to-repay full
 *         and partial, the exit instruction's runs, the limit-order fill).
 *         Such a step waits until the holder has held the borrower side for
 *         the withdrawal delay in force at that moment, counted from the
 *         later of the loan's opening and the holder's receipt of the side's
 *         token, and is refused while the account is locked.
 * @dev    Enforced in ONE place: the vault outflow policy host
 *         (`VaultOutflowFacet`) asks {enforce} for every outflow carrying a
 *         holder-step reason ({isHolderStep}) and for every order-taker
 *         grant (the limit-order lot), before anything moves. A standing
 *         instruction's run reads the same rule through the host's view
 *         (`holderStepBlocker`) and skips with its reason. A reserve draw, a
 *         liquidation, a default, the fallback retry, the periodic settlement
 *         and every claim carry other reasons and never wait.
 *
 *         The delay in force: the account's own delay where protected mode
 *         is on (a looser change still waiting is not in force, since the
 *         vault keeps it pending), else {DEFAULT_WITHDRAWAL_DELAY}.
 */
library LibHolderStepGuard {
    /// @notice The every-account withdrawal delay a holder step waits when
    ///         the account has set no delay of its own (one day).
    uint256 internal constant DEFAULT_WITHDRAWAL_DELAY = 24 hours;

    /// @notice No blocker: the step may run now.
    uint8 internal constant OPEN = 0;
    /// @notice The holder's account (or the paying vault) is locked.
    uint8 internal constant LOCKED = 1;
    /// @notice The borrower side is newly held: the step opens at `opensAt`.
    uint8 internal constant NEWLY_HELD = 2;

    /// @notice Whether `reason` is one of the holder-step reasons the guard
    ///         covers. The set is defined here once.
    function isHolderStep(uint8 reason) internal pure returns (bool) {
        return reason == OutflowReason.HOLDER_PAYMENT || reason == OutflowReason.HOLDER_SALE;
    }

    /// @notice When a holder step on `loanId` opens: the time the current
    ///         holder took the borrower side's token (stamped at the mint
    ///         and at every holder change), plus the delay in force for that
    ///         holder. 0 when no receipt is recorded, which refuses.
    function opensAt(uint256 loanId) internal view returns (uint256) {
        uint256 tokenId = LibVaipakam.storageSlot().loans[loanId].borrowerTokenId;
        uint64 since = LibPositionNFT.heldSince(tokenId);
        if (since == 0) return 0;
        return uint256(since) + delayInForce(LibPositionNFT.ownerOf(tokenId));
    }

    /// @notice The withdrawal delay in force for `account` now.
    function delayInForce(address account) internal view returns (uint256) {
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(account);
        if (c.enabled && c.delay != 0) return c.delay;
        return DEFAULT_WITHDRAWAL_DELAY;
    }

    /// @notice What stops a holder step on `loanId` paid from `payer`'s
    ///         vault now: {OPEN}, {LOCKED} or {NEWLY_HELD} (with the time it
    ///         opens). Lock first: a locked account waits for its unlock
    ///         whatever the time.
    function blocker(uint256 loanId, address payer) internal view returns (uint8 code, uint256 at) {
        address holder = LibPositionNFT.ownerOf(LibVaipakam.storageSlot().loans[loanId].borrowerTokenId);
        if (_held(holder) || (payer != holder && _held(payer))) return (LOCKED, 0);
        at = opensAt(loanId);
        if (at == 0 || block.timestamp < at) return (NEWLY_HELD, at);
        return (OPEN, at);
    }

    /// @notice Refuse a holder step on `loanId` paid from `payer`'s vault
    ///         unless {blocker} says it is open: a lock as
    ///         `PositionNftsLocked(account)`, a newly held side as
    ///         `BorrowerSideNewlyHeld(loanId, opensAt)`.
    function enforce(uint256 loanId, address payer) internal view {
        address holder = LibPositionNFT.ownerOf(LibVaipakam.storageSlot().loans[loanId].borrowerTokenId);
        LibProtectedAccount.requirePositionNotHeld(holder);
        if (payer != holder) LibProtectedAccount.requirePositionNotHeld(payer);
        uint256 at = opensAt(loanId);
        if (at == 0 || block.timestamp < at) revert IVaipakamErrors.BorrowerSideNewlyHeld(loanId, at);
    }

    /// @notice {blocker}, read through its one host (the vault outflow
    ///         policy's `holderStepBlocker`), so a facet that only needs to
    ///         know whether to skip carries no copy of the rule. Bubbles the
    ///         host's revert.
    function blockerViaHost(uint256 loanId, address payer) internal view returns (uint8 code, uint256 at) {
        (bool ok, bytes memory ret) = address(this).staticcall(
            abi.encodeWithSignature("holderStepBlocker(uint256,address)", loanId, payer)
        );
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return abi.decode(ret, (uint8, uint256));
    }

    function _held(address account) private view returns (bool) {
        return LibProtectedAccount.positionExit(account) == LibProtectedAccount.PositionExit.Held;
    }
}
