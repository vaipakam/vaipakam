// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibReentrancyGuard} from "./LibReentrancyGuard.sol";

/**
 * @title  LibCloseOutRead
 * @author Vaipakam Developer Team
 * @notice Whether the price reads running now belong to a step that may rest
 *         on the primary price alone while an announced silence of the
 *         cross-check source is open (#4009): a close-out (a liquidation, a
 *         time-based default, the fallback split inside them), the borrower's
 *         own protection (the exit instruction and the collateral top-up), or
 *         the one read that answers as those steps would
 *         (`ForcedSalePreviewFacet.previewAsCloseOut`, PRC-014).
 * @dev    No other step may. The price reads cannot tell which step called
 *         them, so the answer is taken from the outermost guarded entry
 *         ({LibReentrancyGuard.entrySelector}). Every entry on neither list
 *         (a new borrowing, a withdrawal, a repayment from collateral by
 *         hand, a periodic sale, a view outside any entry) reads the ordinary
 *         answer, which stays refused while a reading is needed. A listed
 *         entry reached inside another entry is not the outermost, so it
 *         reads the ordinary answer: the safe direction.
 *
 *         The lists are compared with the `closeOutPrice` marks in
 *         `contracts/permissionless-steps.json` by
 *         `check-permissionless-steps.mjs`, and
 *         `CloseOutEntrySelectorTest` pins each selector to its facet.
 */
library LibCloseOutRead {
    // The close-outs.
    bytes4 internal constant TRIGGER_LIQUIDATION =
        bytes4(keccak256("triggerLiquidation(uint256,uint256,(uint256,bytes)[])"));
    bytes4 internal constant TRIGGER_LIQUIDATION_DISCOUNTED =
        bytes4(keccak256("triggerLiquidationDiscounted(uint256,uint256,uint256)"));
    bytes4 internal constant TRIGGER_LIQUIDATION_SPLIT =
        bytes4(keccak256("triggerLiquidationSplit(uint256,(uint256,uint256,bytes)[])"));
    bytes4 internal constant TRIGGER_INTERNAL_MATCH_LIQUIDATION =
        bytes4(keccak256("triggerInternalMatchLiquidation(uint256,uint256,uint256)"));
    bytes4 internal constant TRIGGER_DEFAULT = bytes4(keccak256("triggerDefault(uint256,uint256,(uint256,bytes)[])"));
    bytes4 internal constant TRIGGER_BASKET_LIQUIDATION = bytes4(
        keccak256("triggerBasketLiquidation(uint256,(uint256[],(uint256,bytes)[][]),(uint256[],(uint256,bytes)[][]))")
    );
    bytes4 internal constant TRIGGER_BASKET_DEFAULT =
        bytes4(keccak256("triggerBasketDefault(uint256,uint256[],(uint256,bytes)[][])"));
    // The read that answers as they would.
    bytes4 internal constant PREVIEW_AS_CLOSE_OUT = bytes4(keccak256("previewAsCloseOut((uint256,uint8)[])"));

    // The borrower's own protection.
    bytes4 internal constant RUN_EXIT = bytes4(keccak256("runExit(uint256,(uint256,bytes)[],uint64)"));
    bytes4 internal constant RUN_REDUCE = bytes4(keccak256("runReduce(uint256,(uint256,bytes)[],uint64)"));
    bytes4 internal constant TOP_UP_LOAN = bytes4(keccak256("topUpLoan(uint256,uint256,uint256,uint256,bool,address)"));
    bytes4 internal constant RUN_BASKET_EXIT =
        bytes4(keccak256("runBasketExit(uint256,(uint256[],(uint256,bytes)[][]),uint64)"));
    bytes4 internal constant RUN_BASKET_REDUCE =
        bytes4(keccak256("runBasketReduce(uint256,(uint256[],(uint256,bytes)[][]),uint64)"));

    /// @notice True while the outermost guarded entry is on either list.
    function active() internal view returns (bool) {
        bytes4 s = LibReentrancyGuard.entrySelector();
        return s != bytes4(0) && (closeOut(s) || ownProtection(s));
    }

    /// @notice The close-out entries, and the read that answers as they would.
    function closeOut(bytes4 s) internal pure returns (bool) {
        return s == TRIGGER_LIQUIDATION || s == TRIGGER_LIQUIDATION_DISCOUNTED
            || s == TRIGGER_LIQUIDATION_SPLIT || s == TRIGGER_INTERNAL_MATCH_LIQUIDATION || s == TRIGGER_DEFAULT
            || s == TRIGGER_BASKET_LIQUIDATION || s == TRIGGER_BASKET_DEFAULT || s == PREVIEW_AS_CLOSE_OUT;
    }

    /// @notice The entries that carry out the borrower's own protection
    ///         against a close-out. The top-up walk holds no Diamond guard, so
    ///         the entry of its one step per loan is the one named.
    function ownProtection(bytes4 s) internal pure returns (bool) {
        return s == RUN_EXIT || s == RUN_REDUCE || s == TOP_UP_LOAN || s == RUN_BASKET_EXIT || s == RUN_BASKET_REDUCE;
    }
}
