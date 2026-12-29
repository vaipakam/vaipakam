// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
import {IDiamondLoupe} from "@diamond-3/interfaces/IDiamondLoupe.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {SettlementLegFacet} from "../../src/facets/SettlementLegFacet.sol";
import {LenderSideFacet} from "../../src/facets/LenderSideFacet.sol";
import {TreasuryParkFacet} from "../../src/facets/TreasuryParkFacet.sol";

/// @title  LibTestSettlementLeg
/// @notice #3669 — full repay, the in-kind default and the lender claim
///         self-call SettlementLegFacet (a leg the token refuses parks in the
///         payer's vault; the claim releases it). A suite that builds its own
///         Diamond calls {install} after its cut, so those paths are routed,
///         from one selector list (HelperTest reads it too).
library LibTestSettlementLeg {
    function install(address diamond) internal {
        _add(diamond, type(SettlementLegFacet).name, selectors());
        // #3396 — the open-loan lender payment's bookings, which the leg host
        // self-calls, live on LenderSideFacet (the held store's host). A suite
        // that cut no LenderSideFacet, or cut it from an older list, gets them.
        _add(diamond, type(LenderSideFacet).name, bookingSelectors());
        // #3268 — the treasury park left SettlementLegFacet for its own host.
        _add(diamond, type(TreasuryParkFacet).name, treasuryParkSelectors());
    }

    /// @dev Mirrors `DeployDiamond._getTreasuryParkSelectors`.
    function treasuryParkSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](4);
        s[0] = TreasuryParkFacet.treasuryShareOrPark.selector;
        s[1] = TreasuryParkFacet.releaseParkedTreasury.selector;
        s[2] = TreasuryParkFacet.getParkedTreasury.selector;
        s[3] = TreasuryParkFacet.moveTreasuryShare.selector;
    }

    /// @dev Adds `sel` on a fresh `name` deployment unless `sel[0]` is routed.
    ///      A Diamond without the loupe cannot say; the cut then decides.
    function _add(address diamond, string memory name, bytes4[] memory sel) private {
        try IDiamondLoupe(diamond).facetAddress(sel[0]) returns (address host) {
            if (host != address(0)) return;
        } catch {}
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: ArtifactDeploy.deploy(name),
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: sel
        });
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
    }

    /// @dev #3396 — the three LenderSideFacet bookings SettlementLegFacet
    ///      self-calls (part of `DeployDiamond._getLenderSideSelectors`).
    function bookingSelectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](3);
        s[0] = LenderSideFacet.bookHeldArrival.selector;
        s[1] = LenderSideFacet.paySellersFirstOpen.selector;
        s[2] = LenderSideFacet.bookHeldRelease.selector;
    }

    /// @dev Mirrors `DeployDiamond._getSettlementLegSelectors`.
    function selectors() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](25);
        s[0] = SettlementLegFacet.payMatchedLeg.selector;
        s[1] = SettlementLegFacet.moveInKindCollateralOrPark.selector;
        s[2] = SettlementLegFacet.inKindMove.selector;
        s[3] = SettlementLegFacet.releaseParkedLeg.selector;
        s[4] = SettlementLegFacet.getParkedLenderLeg.selector;
        s[5] = SettlementLegFacet.depositLenderShareOrPark.selector;
        s[6] = SettlementLegFacet.depositToStoredLender.selector;
        // #3681 — a reserve-paid repayment's lender due, from the holder's vault.
        s[7] = SettlementLegFacet.deliverLenderDueFromVaultOrPark.selector;
        s[8] = SettlementLegFacet.vaultLegToStoredLender.selector;
        s[9] = SettlementLegFacet.payRepaymentLegs.selector;
        s[10] = SettlementLegFacet.payRentalLegs.selector;
        // #3865 — a fallback's lender slice at its dated in-kind finish.
        s[11] = SettlementLegFacet.moveFallbackSliceOrPark.selector;
        s[12] = SettlementLegFacet.fallbackSliceMove.selector;
        // #3396 — every other lender leg: deliver it, or park it.
        s[13] = SettlementLegFacet.payLenderPayoffOrPark.selector;
        s[14] = SettlementLegFacet.holdLenderFromPayerOrPark.selector;
        s[15] = SettlementLegFacet.holdLenderResidentOrPark.selector;
        s[16] = SettlementLegFacet.holdLenderFromVaultOrPark.selector;
        s[17] = SettlementLegFacet.freezeLenderProceedsOrPark.selector;
        s[18] = SettlementLegFacet.refinancePayoffOrPark.selector;
        s[19] = SettlementLegFacet.refinancePayoffMove.selector;
        s[20] = SettlementLegFacet.vaultLegToStoredLenderOut.selector;
        s[21] = SettlementLegFacet.releaseParkedHeldLeg.selector;
        s[22] = SettlementLegFacet.getParkedHeldLeg.selector;
        // #3268 — an in-place extension's interest for the lender side.
        s[23] = SettlementLegFacet.payExtensionInterest.selector;
        // A rental default's rent, out of the renter's vault.
        s[24] = SettlementLegFacet.payDefaultedRentOrPark.selector;
    }
}
