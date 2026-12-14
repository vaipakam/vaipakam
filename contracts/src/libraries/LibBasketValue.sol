// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title LibBasketValue
 * @author Vaipakam Developer Team
 * @notice #4537 — the value of a basket's legs at opening: each leg's opening
 *         cap, the basket's borrowing power with the weakest-leg limit, and
 *         the opening health factor. Part A2 (value per leg) owns the bodies.
 *
 *         Until A2 fills them in, every entry FAILS CLOSED: it reverts
 *         `BasketNotSupported`, so no basket offer can be filled and no basket
 *         loan opened on a value nobody computed. The signatures are the seam
 *         the offer, accept and match routes (part A3) call, agreed with the
 *         design thread; A2 keeps them when it writes the bodies (it may host
 *         them behind a Diamond self-call under the same names for EIP-170
 *         room).
 */
library LibBasketValue {
    /// @dev The route each stub names in its refusal until A2 fills it in.
    bytes4 internal constant OPENING_CAP = bytes4(keccak256("openingCapBps(address,uint16)"));
    bytes4 internal constant OPENING_VERDICT =
        bytes4(keccak256("basketOpeningVerdict((address,uint256,uint16,uint16)[],address,uint256)"));

    /// @notice The opening cap for one leg: the lower of its tier's cap in
    ///         force (concentration included) and the lender's own cap for
    ///         that asset. `lenderCapBps` 0 means the tier's cap alone, which
    ///         only a borrower's offer accepted directly by a lender may carry;
    ///         a lender's offer or slot always states a cap above zero.
    /// @param asset The leg's asset.
    /// @param lenderCapBps The lender's own cap for the asset, in basis points.
    /// @return capBps The cap the leg opens at, in basis points.
    function openingCapBps(address asset, uint16 lenderCapBps) internal pure returns (uint16 capBps) {
        asset;
        lenderCapBps;
        capBps;
        revert LibLoanCollateral.BasketNotSupported(OPENING_CAP);
    }

    /// @notice Whether a basket of `legs` may back `principal` of
    ///         `lendingAsset` now, with the figures the gate reads, so a
    ///         preview reads the same figures as the opening.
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
        pure
        returns (uint256 powerValue, uint256 healthFactor, bytes memory refusal)
    {
        legs;
        lendingAsset;
        principal;
        powerValue;
        healthFactor;
        refusal = abi.encodeWithSelector(LibLoanCollateral.BasketNotSupported.selector, OPENING_VERDICT);
    }

    /// @notice Revert with {basketOpeningVerdict}'s refusal, if it has one.
    /// @param legs The basket's legs, with the caps they would open at.
    /// @param lendingAsset The asset lent.
    /// @param principal The principal the loan would open with.
    function requireOpenable(LibVaipakam.BasketLeg[] memory legs, address lendingAsset, uint256 principal)
        internal
        pure
    {
        (,, bytes memory refusal) = basketOpeningVerdict(legs, lendingAsset, principal);
        if (refusal.length != 0) {
            assembly ("memory-safe") {
                revert(add(refusal, 0x20), mload(refusal))
            }
        }
    }
}
