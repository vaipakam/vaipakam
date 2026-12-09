// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibReentrancyGuard} from "./LibReentrancyGuard.sol";

/**
 * @title  LibCloseOutRead
 * @author Vaipakam Developer Team
 * @notice Whether the price reads running now belong to a close-out (#4009,
 *         rule set B, approved 2026-12-03): a liquidation, a time-based
 *         default, and the fallback split that runs inside them.
 * @dev    A close-out may use the primary answer alone once the cross-check
 *         source's silence for an asset has been announced on-chain and a
 *         full wait has passed; no other step may. The price reads cannot
 *         tell which step called them, so the answer is taken from the
 *         outermost guarded entry ({LibReentrancyGuard.entrySelector}): only
 *         the six close-out entries below read the guard's close-out answer.
 *         Every other entry (a new borrowing, a withdrawal, a preview, a
 *         view outside any entry) reads the ordinary answer, which stays
 *         refused while a reading is needed. A close-out entry reached
 *         inside another entry is not the outermost, so it reads the
 *         ordinary answer: the safe direction.
 *         `CloseOutEntrySelectorTest` pins each selector to its facet.
 */
library LibCloseOutRead {
    bytes4 internal constant TRIGGER_LIQUIDATION =
        bytes4(keccak256("triggerLiquidation(uint256,uint256,(uint256,bytes)[])"));
    bytes4 internal constant TRIGGER_PARTIAL_LIQUIDATION =
        bytes4(keccak256("triggerPartialLiquidation(uint256,uint256,(uint256,bytes)[])"));
    bytes4 internal constant TRIGGER_LIQUIDATION_DISCOUNTED =
        bytes4(keccak256("triggerLiquidationDiscounted(uint256,bytes)"));
    bytes4 internal constant TRIGGER_LIQUIDATION_SPLIT =
        bytes4(keccak256("triggerLiquidationSplit(uint256,(uint256,uint256,bytes)[])"));
    bytes4 internal constant TRIGGER_INTERNAL_MATCH_LIQUIDATION =
        bytes4(keccak256("triggerInternalMatchLiquidation(uint256,uint256,uint256)"));
    bytes4 internal constant TRIGGER_DEFAULT = bytes4(keccak256("triggerDefault(uint256,uint256,(uint256,bytes)[])"));

    /// @notice True while the outermost guarded entry is a close-out.
    function active() internal view returns (bool) {
        bytes4 s = LibReentrancyGuard.entrySelector();
        return s == TRIGGER_LIQUIDATION || s == TRIGGER_PARTIAL_LIQUIDATION || s == TRIGGER_LIQUIDATION_DISCOUNTED
            || s == TRIGGER_LIQUIDATION_SPLIT || s == TRIGGER_INTERNAL_MATCH_LIQUIDATION || s == TRIGGER_DEFAULT;
    }
}
