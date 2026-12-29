// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {BasketFacet} from "../facets/BasketFacet.sol";

/**
 * @title LibBasketValue
 * @author Vaipakam Developer Team
 * @notice #4537 — the value of a basket's legs at opening: each leg's opening
 *         cap, the basket's borrowing power with the weakest-leg limit, the
 *         opening health factor, and the stamps the opening writes. The
 *         offer, accept and match routes (part A3) call these names.
 *
 *         Part A2 hosts the rules once, on `BasketFacet`, and each entry here
 *         is a self-call to it, so the hosts near EIP-170 carry one call
 *         instead of the valuation, and a preview reads exactly the figures
 *         the opening does.
 */
library LibBasketValue {
    /// @notice The opening cap for one leg: the lower of its tier's cap in
    ///         force (concentration included) and the lender's own cap for
    ///         that asset. `lenderCapBps` 0 means the tier's cap alone, which
    ///         only a borrower's offer accepted directly by a lender may carry;
    ///         a lender's offer or slot always states a cap above zero.
    /// @param asset The leg's asset.
    /// @param lendingAsset The asset the basket loan lends.
    /// @param lenderCapBps The lender's own cap for the asset, in basis points.
    /// @return capBps The cap the leg opens at, in basis points.
    function openingCapBps(address asset, address lendingAsset, uint16 lenderCapBps)
        internal
        view
        returns (uint16 capBps)
    {
        (capBps,,) = BasketFacet(address(this)).basketLegOpeningCap(asset, lendingAsset, lenderCapBps);
    }

    /// @notice Whether a basket of `legs` may back `principal` of
    ///         `lendingAsset` now, with the figures the gate reads, so a
    ///         preview reads the same figures as the opening. Each leg's
    ///         amount is asked against its asset's exposure limit as new, so
    ///         the opening asks this before it places the basket's lien.
    /// @param legs The basket's legs, with the caps they would open at.
    /// @param lendingAsset The asset lent.
    /// @param principal The principal the loan would open with.
    /// @return powerValue The basket's borrowing power in the numeraire (1e18),
    ///         the weakest-leg limit applied.
    /// @return healthFactor The opening health factor (1e18).
    /// @return refusal The ABI-encoded custom error the opening would raise,
    ///         empty when the basket may open.
    function basketOpeningVerdict(LibVaipakam.BasketLeg[] memory legs, address lendingAsset, uint256 principal)
        internal
        view
        returns (uint256 powerValue, uint256 healthFactor, bytes memory refusal)
    {
        return BasketFacet(address(this)).basketOpeningVerdict(legs, lendingAsset, principal);
    }

    /// @notice Revert with {basketOpeningVerdict}'s refusal, if it has one.
    /// @param legs The basket's legs, with the caps they would open at.
    /// @param lendingAsset The asset lent.
    /// @param principal The principal the loan would open with.
    function requireOpenable(LibVaipakam.BasketLeg[] memory legs, address lendingAsset, uint256 principal)
        internal
        view
    {
        (,, bytes memory refusal) = basketOpeningVerdict(legs, lendingAsset, principal);
        if (refusal.length != 0) {
            assembly ("memory-safe") {
                revert(add(refusal, 0x20), mload(refusal))
            }
        }
    }

    /// @notice Stamp basket loan `loanId`'s legs (tier and liquidation line
    ///         each), refusing a leg whose line is below the borrower's bound
    ///         for it (#4475, per leg). The opening calls it once, after the
    ///         legs are recorded and in the same transaction as
    ///         {requireOpenable}; the health factor refuses a basket that
    ///         carries no stamps.
    /// @param loanId The basket loan.
    /// @param minLinesBps The borrower's lowest accepted line per leg, in leg
    ///        order (0 accepts any line).
    function stampLegs(uint256 loanId, uint16[] memory minLinesBps) internal {
        BasketFacet(address(this)).stampBasketLegs(loanId, minLinesBps);
    }
}
