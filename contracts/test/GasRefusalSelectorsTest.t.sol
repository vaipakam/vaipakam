// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultListingLockers} from "../src/vault/VaultListingLockers.sol";
import {Test} from "forge-std/Test.sol";
import {LibGasRefusal} from "../src/libraries/LibGasRefusal.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {LibSafeRead} from "../src/oracle/LibSafeRead.sol";
import {LibLegAttempt} from "../src/libraries/LibLegAttempt.sol";
import {StandingInstructionFacet} from "../src/facets/StandingInstructionFacet.sol";
import {ProtocolBroadcastFacet} from "../src/facets/ProtocolBroadcastFacet.sol";
import {VaultProtectionBase} from "../src/vault/VaultProtectionBase.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {RateReference} from "../src/oracle/reference/RateReference.sol";
import {LenderSideFacet} from "../src/facets/LenderSideFacet.sol";

/// @dev Holds each named gas refusal {LibGasRefusal} lists equal to the
///      error it names, and checks the list's two answers.
contract GasRefusalSelectorsTest is Test {
    function test_eachConstantIsTheErrorItNames() public pure {
        assertEq(LibGasRefusal.PRICE_READ_OUT_OF_GAS, LibPriceGuard.PriceReadOutOfGas.selector);
        assertEq(LibGasRefusal.PRICE_READ_OUT_OF_GAS, LibSafeRead.PriceReadOutOfGas.selector);
        assertEq(LibGasRefusal.SETTLEMENT_ATTEMPT_OUT_OF_GAS, LibLegAttempt.SettlementAttemptOutOfGas.selector);
        assertEq(LibGasRefusal.STEP_OUT_OF_GAS, StandingInstructionFacet.StepOutOfGas.selector);
        assertEq(LibGasRefusal.TIER_PUSH_OUT_OF_GAS, ProtocolBroadcastFacet.TierPushOutOfGas.selector);
        assertEq(LibGasRefusal.PLATFORM_APPLY_OUT_OF_GAS, VaultProtectionBase.PlatformApplyOutOfGas.selector);
        assertEq(LibGasRefusal.COLLECTION_CALL_GAS_SHORT, VaipakamVaultImplementation.CollectionCallGasShort.selector);
        assertEq(LibGasRefusal.UPDATE_OUT_OF_GAS, RateReference.UpdateOutOfGas.selector);
        assertEq(LibGasRefusal.ADVANCE_PAYOUT_OUT_OF_GAS, LenderSideFacet.AdvancePayoutOutOfGas.selector);
        assertEq(LibGasRefusal.LOT_RETURN_OUT_OF_GAS, VaultListingLockers.LotReturnOutOfGas.selector);
    }

    function test_isNamed_readsTheSelectorOnly() public pure {
        assertTrue(LibGasRefusal.isNamed(abi.encodeWithSelector(LibGasRefusal.PRICE_READ_OUT_OF_GAS)));
        assertTrue(LibGasRefusal.isNamed(abi.encodeWithSelector(LibGasRefusal.UPDATE_OUT_OF_GAS, uint256(7))));
        assertFalse(LibGasRefusal.isNamed(""));
        assertFalse(LibGasRefusal.isNamed(hex"8660c9"));
        assertFalse(LibGasRefusal.isNamed(abi.encodeWithSignature("Error(string)", "x")));
    }

    function test_starved_unnamedFailure_byTheUnspentShare() public view {
        uint256 left = gasleft();
        // Nothing named, and almost all of a large allowance unspent: a refusal.
        assertFalse(LibGasRefusal.starved("", left, 0));
        // Nothing named, and less than a sixteenth of what was given left: starved.
        assertTrue(LibGasRefusal.starved("", left * 32, 0));
        // The caller's own margin counts on top.
        assertTrue(LibGasRefusal.starved("", 0, left + 1));
    }
}
