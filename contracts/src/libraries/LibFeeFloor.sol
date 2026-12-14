// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";

/**
 * @title  LibFeeFloor
 * @author Vaipakam Developer Team
 * @notice #3649 stage 3 / #4226 — how the fees that feed the reserve are
 *         divided between the treasury and the reserve
 *         (`docs/DesignsAndPlans/ShortfallReserveDesign.md` section 8).
 *         - Initiation fee: what is left of the fee charged after the paid
 *           slices (the remainder, never under half of the fee charged) is
 *           split at the treasury's part of the remainder (default 50%, a
 *           setting bounded 25% to 75%).
 *         - An extension's added initiation fee: the same split. It carries
 *           no slices, so the whole added fee is a remainder.
 *         - Treasury share of an ERC-20 loan's interest: the treasury keeps
 *           the part up to its floor, a share of the interest it was taken
 *           from (default 1%), capped at half of the share the loan was
 *           opened with; the part above is the reserve's.
 *         - A parked share released later keeps the treasury part fixed when
 *           it was parked.
 *         - Every other fee is the treasury's whole.
 * @dev    The split itself runs once, in `TreasuryFeeFacet`, on what
 *         arrived. The treasury's part rounds UP, so the treasury is never
 *         short by rounding. The one other reader is the settlement leg that
 *         parks a refused treasury share ({treasuryPartOf}).
 */
library LibFeeFloor {
    /// @notice The settings in force, defaults resolved, in basis points:
    ///         the treasury's part of a remainder, and the interest floor.
    function settings() internal view returns (uint256 remainderTreasuryBps, uint256 interestFloorBps) {
        LibVaipakam.FeeFloorConfig storage c = LibVaipakam.storageSlot().feeFloorCfg;
        remainderTreasuryBps =
            c.remainderTreasuryBps == 0 ? LibVaipakam.FEE_REMAINDER_TREASURY_BPS_DEFAULT : c.remainderTreasuryBps;
        interestFloorBps = c.interestBps == 0 ? LibVaipakam.FEE_FLOOR_INTEREST_BPS_DEFAULT : c.interestBps;
    }

    // ── Fee bases ────────────────────────────────────────────────────────

    /// @notice A fee the treasury keeps whole (not split).
    function other() internal pure returns (ITreasuryFeeHost.FeeBasis memory) {
        return ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Other, 0, 0);
    }

    /// @notice An initiation fee's remainder, after the paid slices.
    function initiation() internal pure returns (ITreasuryFeeHost.FeeBasis memory) {
        return ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Initiation, 0, 0);
    }

    /// @notice A treasury share of `interestAmount`, on a loan opened with
    ///         the treasury share `shareBps` (its resolved
    ///         `treasuryFeeBpsAtInit`).
    function interest(uint256 interestAmount, uint256 shareBps)
        internal
        pure
        returns (ITreasuryFeeHost.FeeBasis memory)
    {
        return ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Interest, interestAmount, shareBps);
    }

    /// @notice An extension's added initiation fee: split like a remainder.
    function extension() internal pure returns (ITreasuryFeeHost.FeeBasis memory) {
        return ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Extension, 0, 0);
    }

    /// @notice A parked treasury share released later (#3669): `floor` is
    ///         the treasury's part, fixed when the share was parked.
    function released(uint256 floor) internal pure returns (ITreasuryFeeHost.FeeBasis memory) {
        return ITreasuryFeeHost.FeeBasis(ITreasuryFeeHost.FeeKind.Released, floor, 0);
    }

    // ── The split ────────────────────────────────────────────────────────

    /// @notice The treasury's part of `amount` of a fee with basis `basis`.
    /// @dev    An initiation remainder or an extension's added fee: the
    ///         treasury's part of the remainder in force, rounded up. An
    ///         interest share: the lesser of the floor in force on the
    ///         interest (rounded up) and half of the share the loan was
    ///         opened with on the interest (rounded down). A loan keeps its
    ///         opening share, so a floor raised later can never send an older
    ///         loan's whole share to the treasury; the cap holds the rule per
    ///         loan, before any discount. A released share: the part fixed at
    ///         parking. Any other fee: all of it. Never more than `amount`.
    function treasuryPartOf(ITreasuryFeeHost.FeeBasis memory basis, uint256 amount) internal view returns (uint256) {
        ITreasuryFeeHost.FeeKind kind = basis.kind;
        uint256 part;
        if (kind == ITreasuryFeeHost.FeeKind.Other) {
            return amount;
        } else if (kind == ITreasuryFeeHost.FeeKind.Released) {
            part = basis.base;
        } else if (kind == ITreasuryFeeHost.FeeKind.Interest) {
            (, uint256 interestBps) = settings();
            part = (basis.base * interestBps + LibVaipakam.BASIS_POINTS - 1) / LibVaipakam.BASIS_POINTS;
            uint256 halfShare = (basis.base * basis.shareBps) / (2 * LibVaipakam.BASIS_POINTS);
            if (halfShare < part) part = halfShare;
        } else {
            // Initiation remainder or extension.
            (uint256 remainderTreasuryBps,) = settings();
            part = (amount * remainderTreasuryBps + LibVaipakam.BASIS_POINTS - 1) / LibVaipakam.BASIS_POINTS;
        }
        return part < amount ? part : amount;
    }

    /// @notice Split `amount` of a fee with basis `basis` into the
    ///         treasury's part and the reserve's part.
    function split(ITreasuryFeeHost.FeeBasis memory basis, uint256 amount)
        internal
        view
        returns (uint256 treasuryPart, uint256 reservePart)
    {
        treasuryPart = treasuryPartOf(basis, amount);
        reservePart = amount - treasuryPart;
    }
}
