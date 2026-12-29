// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibGasRefusal
 * @author Vaipakam Developer Team
 * @notice The one answer to "did this failed call fail for want of gas?",
 *         for an executor that records a failed step as a skip and carries
 *         on. Such an executor must never record a starved step as a skip:
 *         the caller picks the gas, so a starved step that reads as a
 *         refusal lets any caller turn a payable step into a skip.
 * @dev    A call can fail for want of gas in two ways, and this library
 *         answers both.
 *
 *         1. **By name.** Every place that measures its own gas before a
 *            call it must not starve refuses with a named error. Those
 *            names are listed here once, by selector, so an executor checks
 *            one list rather than one error. The cross-facet bubble helpers
 *            (`LibRevert`, `LibFacet`) pass revert data on unchanged, and
 *            the price-read wrappers (`LibPriceRead`, `PriceGuardReader`)
 *            pass {PriceReadOutOfGas} on by name, so a named refusal
 *            reaches the executor with its own selector whatever the depth.
 *         2. **Without a name.** A frame that simply runs out returns no
 *            data, and a bubble helper may re-raise that as a generic
 *            error. Either way the failed call left the executor almost
 *            nothing of what it was given. {starved} answers that from the
 *            gas the executor held before the call and holds after it.
 *
 *         A refusal for any other reason (a distrusted or stale price, a
 *         token that refused, a rule) carries its own name and leaves most
 *         of the gas unspent, so it stays a refusal: a bad feed cannot stall
 *         an executor by reading as starvation.
 *
 *         The selectors are written as constants (not imported from their
 *         declaring contracts, several of which import executors that use
 *         this library), and `GasRefusalSelectorsTest` holds each one equal
 *         to the error it names. A new named gas refusal is added here and
 *         to that test.
 */
library LibGasRefusal {
    /// @notice `LibPriceGuard.PriceReadOutOfGas()` (also `LibSafeRead`'s,
    ///         same signature): a price read held less than its budget.
    bytes4 internal constant PRICE_READ_OUT_OF_GAS = bytes4(keccak256("PriceReadOutOfGas()"));
    /// @notice `LibLegAttempt.SettlementAttemptOutOfGas()`: a settlement
    ///         leg's fixed allowance could not reach its call.
    bytes4 internal constant SETTLEMENT_ATTEMPT_OUT_OF_GAS = bytes4(keccak256("SettlementAttemptOutOfGas()"));
    /// @notice `StandingInstructionFacet.StepOutOfGas()`: a standing
    ///         instruction walk's step was starved.
    bytes4 internal constant STEP_OUT_OF_GAS = bytes4(keccak256("StepOutOfGas()"));
    /// @notice `ProtocolBroadcastFacet.TierPushOutOfGas()`: a tier push held
    ///         less than its budget.
    bytes4 internal constant TIER_PUSH_OUT_OF_GAS = bytes4(keccak256("TierPushOutOfGas()"));
    /// @notice `VaultProtectionBase.PlatformApplyOutOfGas()`: a protected
    ///         vault's platform step ran out.
    bytes4 internal constant PLATFORM_APPLY_OUT_OF_GAS = bytes4(keccak256("PlatformApplyOutOfGas()"));
    /// @notice `VaipakamVaultImplementation.CollectionCallGasShort()`: a
    ///         collection call could not be given its whole cap.
    bytes4 internal constant COLLECTION_CALL_GAS_SHORT = bytes4(keccak256("CollectionCallGasShort()"));
    /// @notice `RateReference.UpdateOutOfGas()`: a rate reference source
    ///         read held less than its budget.
    bytes4 internal constant UPDATE_OUT_OF_GAS = bytes4(keccak256("UpdateOutOfGas()"));
    /// @notice `LenderSideFacet.AdvancePayoutOutOfGas()`: an advance's
    ///         payout inside a holder's step failed for want of gas.
    bytes4 internal constant ADVANCE_PAYOUT_OUT_OF_GAS = bytes4(keccak256("AdvancePayoutOutOfGas()"));

    /// @notice `VaultListingLockers.LotReturnOutOfGas()`: an ended listing's
    ///         return of its lot could not be given its whole allowance.
    bytes4 internal constant LOT_RETURN_OUT_OF_GAS = bytes4(keccak256("LotReturnOutOfGas()"));

    /// @notice What share of the gas it was given a failed call must leave
    ///         unspent for its failure to count as its own: one sixteenth. A
    ///         call that runs out leaves about 1/64 per frame it ran out in,
    ///         so this covers a starved call up to four frames deep. A real
    ///         refusal that spent more than fifteen sixteenths reads as
    ///         starvation only at a gas limit that low; a runner with more
    ///         gas gets the refusal.
    uint256 internal constant UNSPENT_SHARE_DIVISOR = 16;

    /// @notice True when `ret` is one of the named gas refusals.
    /// @param  ret The failed call's revert data.
    function isNamed(bytes memory ret) internal pure returns (bool) {
        if (ret.length < 4) return false;
        bytes4 sel = bytes4(ret);
        return sel == PRICE_READ_OUT_OF_GAS || sel == SETTLEMENT_ATTEMPT_OUT_OF_GAS || sel == STEP_OUT_OF_GAS
            || sel == TIER_PUSH_OUT_OF_GAS || sel == PLATFORM_APPLY_OUT_OF_GAS || sel == COLLECTION_CALL_GAS_SHORT
            || sel == UPDATE_OUT_OF_GAS || sel == ADVANCE_PAYOUT_OUT_OF_GAS
            || sel == LOT_RETURN_OUT_OF_GAS;
    }

    /// @notice True when a failed call failed for want of gas: it refused
    ///         with a named gas refusal, or it left less than
    ///         1/{UNSPENT_SHARE_DIVISOR} of `given` plus `margin`.
    /// @param  ret    The failed call's revert data.
    /// @param  given  `gasleft()` just before the call.
    /// @param  margin What the caller itself needs after the call to act on
    ///                the failure (record it, carry on).
    function starved(bytes memory ret, uint256 given, uint256 margin) internal view returns (bool) {
        return isNamed(ret) || gasleft() < given / UNSPENT_SHARE_DIVISOR + margin;
    }
}
