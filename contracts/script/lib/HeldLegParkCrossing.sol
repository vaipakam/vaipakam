// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondLoupe} from "@diamond-3/interfaces/IDiamondLoupe.sol";
import {SettlementLegFacet} from "../../src/facets/SettlementLegFacet.sol";

/**
 * @title  HeldLegParkCrossing
 * @notice The one refusal the curated in-place refreshes take against a
 *         Diamond from before every lender leg could be parked (#3396). From
 *         that boundary the repayment, periodic, preclose, refinance,
 *         swap-to-repay, collateral-sale and liquidation facets pay the lender
 *         side through SettlementLegFacet's `...OrPark` entries, and the six
 *         EncumbranceMutateFacet entries they used before are gone. A curated
 *         refresh replaces some callers without that host, so a refreshed
 *         caller would revert `FunctionDoesNotExist` on an unrouted self-call.
 *         The park records are new storage, so the crossing is a fresh deploy
 *         or the all-facets refresh, never a curated subset.
 */
library HeldLegParkCrossing {
    /// @notice The target Diamond predates the park of every lender leg.
    error PredatesHeldLegPark(address diamond);

    /// @notice Refuse a Diamond that routes the held-record release or the
    ///         resident payout entry to no facet. Call it before anything is
    ///         deployed, so a refused run sends nothing.
    function requireRouted(address diamond) internal view {
        IDiamondLoupe loupe = IDiamondLoupe(diamond);
        if (
            loupe.facetAddress(SettlementLegFacet.releaseParkedHeldLeg.selector) == address(0)
                || loupe.facetAddress(SettlementLegFacet.holdLenderResidentOrPark.selector) == address(0)
        ) revert PredatesHeldLegPark(diamond);
    }
}
