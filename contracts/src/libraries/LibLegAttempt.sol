// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibPriceGuard} from "./LibPriceGuard.sol";
import {LibTierRecord} from "./LibTierRecord.sol";
import {LibRevert} from "./LibRevert.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/// @title  LibLegAttempt
/// @notice #3669 — the one attempt rule for a settlement leg a token may
///         refuse: a self-call given exactly {ATTEMPT_GAS}, made only when
///         that much can reach it. Shared by `SettlementLegFacet` (the lender
///         side's legs) and `TreasuryParkFacet` (the treasury's share), so
///         both park on the same terms.
library LibLegAttempt {
    /// @notice The gas each attempt to move a leg is given: exactly this,
    ///         well above a vault-to-vault move that also creates the payee's
    ///         vault. A treasury leg values its fee for the fee log, a
    ///         Diamond self-call that must be able to hand the price guard
    ///         its whole read budget, so the figure is that self-call's
    ///         headroom ({LibPriceGuard.SELF_READ_GAS}) plus the room the
    ///         move itself needs; it moves with the guard's figure (#4003)
    ///         and is headroom, not gas spent. The tier-record refresh a
    ///         VPFI move triggers (#1820) is not part of it: the attempt
    ///         defers it (LibTierRecord deferral) and {attempt} runs it after
    ///         a successful move, in the settling frame, so a stale record
    ///         cannot make a deliverable leg park.
    uint256 internal constant ATTEMPT_GAS =
        (LibPriceGuard.SELF_READ_GAS * 64) / 63 + LibPriceGuard.CALL_OVERHEAD_GAS + 400_000;
    /// @dev The CALL's own cost that the 63/64 rule applies after.
    uint256 private constant CALL_OVERHEAD_GAS = 20_000;

    /// @notice Less gas was left than an attempt is given; the step reverts so
    ///         a deliverable leg can never be parked by withholding gas.
    error SettlementAttemptOutOfGas();

    /// @dev One attempt with exactly {ATTEMPT_GAS}, made only when that much
    ///      can reach it. The tier records of the owners whose VPFI the move
    ///      changed are refreshed after it, here, outside the allowance; a
    ///      move that reverted noted no one. #3396 — a move that arrived short
    ///      (`TokenDeliveryShort`) is not a token refusing the payee: the
    ///      payee would be paid in full later from a park the token already
    ///      shrank. It surfaces as the refusal it is, never parked.
    function attempt(bytes memory data) internal returns (bool ok, bytes memory ret) {
        if (gasleft() < ATTEMPT_GAS + ATTEMPT_GAS / 63 + CALL_OVERHEAD_GAS) revert SettlementAttemptOutOfGas();
        LibTierRecord.beginDeferral();
        (ok, ret) = address(this).call{gas: ATTEMPT_GAS}(data);
        if (!ok && ret.length >= 4 && bytes4(ret) == IVaipakamErrors.TokenDeliveryShort.selector) {
            LibRevert.bubbleOnFailureTyped(false, ret, IVaipakamErrors.TokenDeliveryShort.selector);
        }
        address[] memory owners = LibTierRecord.endDeferral();
        for (uint256 i; i < owners.length; ++i) {
            LibTierRecord.refresh(owners[i]);
        }
    }
}
