// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/// @title LoanFiguresFacet
/// @author Vaipakam Developer Team
/// @notice The settings a priced loan's figures come from: each tier's cap,
///         its ceiling and its liquidation line, the margin between a cap and
///         a line, the least cap, the lending limit, and how a liquidation
///         closes a loan (the closing line, the target and the very small
///         debt).
/// @dev    One place, because the settings bound each other: every setter
///         writes and then runs the one check of the whole set
///         ({_requireSound}, PRC-618), so no order of changes leaves a cap
///         near its line or a closing line under the highest line. The
///         figures themselves are read through {LibLoanFigures} and the
///         accessors in {LibVaipakam}; nothing here moves value or touches a
///         loan. Every setter is ADMIN_ROLE's, the Timelock after handover,
///         and binds new loans only: an open loan keeps what it recorded.
contract LoanFiguresFacet is DiamondAccessControl {
    // ─── Events ──────────────────────────────────────────────────────────

    /// @notice Each tier's ceiling and peer haircut changed.
    /// @custom:event-category informational/config
    event TierLtvParamsSet(
        uint16 tier1CeilBps, uint16 tier1HaircutBps,
        uint16 tier2CeilBps, uint16 tier2HaircutBps,
        uint16 tier3CeilBps, uint16 tier3HaircutBps
    );

    /// @notice Each tier's default cap changed; zero = the library default.
    /// @custom:event-category informational/config
    event TierMaxInitLtvBpsSet(uint16 tier1, uint16 tier2, uint16 tier3);

    /// @notice Each tier's liquidation line changed; zero = the library
    ///         default.
    /// @custom:event-category informational/config
    event TierLiquidationLtvBpsSet(uint16 tier1, uint16 tier2, uint16 tier3);

    /// @notice The margin and the least cap changed (the values in force).
    /// @custom:event-category informational/config
    event CapLimitsSet(uint16 capLineMarginBps, uint16 leastCapBps);

    /// @notice The lending limit changed (the value in force).
    /// @custom:event-category informational/config
    event LendingLimitSet(uint16 limitX100);

    /// @notice How a liquidation closes a new loan changed (the values in
    ///         force; the very small debt in whole units of the numeraire).
    /// @custom:event-category informational/config
    event ClosingFiguresSet(uint16 closingLineBps, uint16 closingTargetBps, uint32 verySmallDebt);

    // ─── Errors ──────────────────────────────────────────────────────────

    error TierLtvCeilZero(uint8 tier);
    error TierLtvCeilTooHigh(uint8 tier, uint16 ceilBps, uint256 maxBps);
    error TierLtvHaircutTooHigh(uint8 tier, uint16 haircutBps);
    error TierLtvCeilsNonMonotonic(uint16 tier1CeilBps, uint16 tier2CeilBps, uint16 tier3CeilBps);
    error TierLtvBpsTooHigh(uint256 provided, uint256 maxAllowed);
    error NonMonotoneTierLtvBps(uint256 t1, uint256 t2, uint256 t3);
    error TierLiquidationLtvBpsTooHigh(uint256 provided, uint256 maxAllowed);
    error TierLiquidationLtvBpsTooLow(uint256 provided, uint256 minAllowed);
    error NonMonotoneTierLiquidationLtvBps(uint256 t1, uint256 t2, uint256 t3);

    /// @notice PRC-618 — with this change a cap of `tier` (its default cap or
    ///         its ceiling; the least cap for tier 0) would stand at
    ///         `capBps`, above the tier's liquidation line less the margin,
    ///         `mostBps`.
    error CapAboveLineLessMargin(uint8 tier, uint256 capBps, uint256 mostBps);
    /// @notice PRM-071 - with this change the default cap of `tier` would
    ///         stand at `capBps`, above that tier's ceiling, `ceilingBps`.
    error TierCapAboveCeiling(uint8 tier, uint256 capBps, uint256 ceilingBps);

    /// @notice PRM-170 — with this change the highest liquidation line
    ///         (`highestLineBps`) over the closing line (`closingLineBps`)
    ///         would pass `CLOSING_LTV_BPS_MAX`, so a loan at its closing
    ///         line could hold too little to pay what it owes.
    error ClosingLineTooLow(uint256 closingLineBps, uint256 highestLineBps);

    /// @notice Max haircut governance may configure (10pp = 1000 BPS).
    ///         A haircut larger than that would push the autonomous
    ///         cache so far below the peer reading that the gate becomes
    ///         vacuous.
    uint16 internal constant TIER_LTV_HAIRCUT_CEIL_BPS = 1_000;

    // ─── Setters: caps and ceilings ──────────────────────────────────────

    /**
     * @notice Set every tier's GOVERNANCE CEILING and peer haircut
     *         atomically. Phase 7 of AutonomousLtvAndOracleFallback.md,
     *         reshaped by #3547.
     * @dev    The ceiling is the most a tier's cap may ever be: a fresh peer
     *         reading replaces the tier default ({setTierMaxInitLtvBps}),
     *         lower or higher, and the result is clipped to this ceiling at
     *         every read (`LibVaipakam.effectiveTierMaxInitLtvBps`), so a
     *         lowered ceiling binds the next loan with no cache refresh.
     *         There is no floor: a peer reading below the default is used.
     *
     *         Each ceiling is above zero and at most
     *         `MAX_TIER_INIT_LTV_BPS_CEIL`; each haircut at most 10 points;
     *         ceilings do not fall with depth; and {_requireSound}.
     */
    function setTierLtvParams(
        uint16 tier1CeilBps, uint16 tier1HaircutBps,
        uint16 tier2CeilBps, uint16 tier2HaircutBps,
        uint16 tier3CeilBps, uint16 tier3HaircutBps
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _writeTierLtvParams(1, tier1CeilBps, tier1HaircutBps);
        _writeTierLtvParams(2, tier2CeilBps, tier2HaircutBps);
        _writeTierLtvParams(3, tier3CeilBps, tier3HaircutBps);
        if (tier1CeilBps > tier2CeilBps || tier2CeilBps > tier3CeilBps) {
            revert TierLtvCeilsNonMonotonic(tier1CeilBps, tier2CeilBps, tier3CeilBps);
        }
        _requireSound();
        emit TierLtvParamsSet(
            tier1CeilBps, tier1HaircutBps,
            tier2CeilBps, tier2HaircutBps,
            tier3CeilBps, tier3HaircutBps
        );
    }

    /// @notice Set each tier's DEFAULT cap (bps). Any field `0` restores its
    ///         library default (5000 / 6000 / 6500).
    /// @dev    #3547 — the default applies while there is no usable peer
    ///         reading (none yet, paused, or over 14 days old); a usable
    ///         reading replaces it, lower or higher, and the tier's ceiling
    ///         bounds the result either way. On the values in force: they do
    ///         not fall with depth, none is above
    ///         `MAX_TIER_INIT_LTV_BPS_CEIL`, and {_requireSound}.
    function setTierMaxInitLtvBps(uint16 tier1, uint16 tier2, uint16 tier3)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.tier1MaxInitLtvBps = tier1;
        c.tier2MaxInitLtvBps = tier2;
        c.tier3MaxInitLtvBps = tier3;
        uint256 t1 = LibVaipakam.cfgTier1MaxInitLtvBps();
        uint256 t2 = LibVaipakam.cfgTier2MaxInitLtvBps();
        uint256 t3 = LibVaipakam.cfgTier3MaxInitLtvBps();
        uint256 most = LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL;
        if (t1 > most) revert TierLtvBpsTooHigh(t1, most);
        if (t2 > most) revert TierLtvBpsTooHigh(t2, most);
        if (t3 > most) revert TierLtvBpsTooHigh(t3, most);
        if (t1 > t2 || t2 > t3) revert NonMonotoneTierLtvBps(t1, t2, t3);
        _requireSound();
        emit TierMaxInitLtvBpsSet(tier1, tier2, tier3);
    }

    /// @notice Set how far every cap lies below its tier's liquidation line
    ///         [PRM-084] and the least cap of a loan with no tier [PRM-083],
    ///         both in basis points. Zero restores a default (10 points,
    ///         20%).
    /// @dev    5 to 30 points and 10% to 40%, and {_requireSound}.
    function setCapLimits(uint16 capLineMarginBps, uint16 leastCapBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.LoanFigureSettings storage f = LibVaipakam.storageSlot().loanFigureSettings;
        f.capLineMarginBps = capLineMarginBps;
        f.leastCapBps = leastCapBps;
        uint256 margin = LibVaipakam.cfgCapLineMarginBps();
        uint256 least = LibVaipakam.cfgLeastCapBps();
        _inRange("capLineMargin", margin, LibVaipakam.CAP_LINE_MARGIN_BPS_MIN, LibVaipakam.CAP_LINE_MARGIN_BPS_MAX);
        _inRange("leastCap", least, LibVaipakam.LEAST_CAP_BPS_MIN, LibVaipakam.LEAST_CAP_BPS_MAX);
        _requireSound();
        emit CapLimitsSet(uint16(margin), uint16(least));
    }

    // ─── Setters: liquidation lines ──────────────────────────────────────

    /// @notice Set each tier's LIQUIDATION line (bps). Each `0` restores its
    ///         library default (7500 / 8000 / 8500).
    /// @dev    On the values in force: each lies in its own tier's range,
    ///         they do not fall with depth (the thinnest collateral has the
    ///         lowest line), and {_requireSound}. A loan records its line when
    ///         it opens, so a change binds new loans only.
    function setTierLiquidationLtvBps(uint16 tier1, uint16 tier2, uint16 tier3)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.ProtocolConfig storage c = LibVaipakam.storageSlot().protocolCfg;
        c.tier1LiquidationLtvBps = tier1;
        c.tier2LiquidationLtvBps = tier2;
        c.tier3LiquidationLtvBps = tier3;
        uint256 t1 = LibVaipakam.cfgTier1LiquidationLtvBps();
        uint256 t2 = LibVaipakam.cfgTier2LiquidationLtvBps();
        uint256 t3 = LibVaipakam.cfgTier3LiquidationLtvBps();
        _requireLine(t1, LibVaipakam.TIER1_LIQUIDATION_LTV_BPS_MIN, LibVaipakam.TIER1_LIQUIDATION_LTV_BPS_MAX);
        _requireLine(t2, LibVaipakam.TIER2_LIQUIDATION_LTV_BPS_MIN, LibVaipakam.TIER2_LIQUIDATION_LTV_BPS_MAX);
        _requireLine(t3, LibVaipakam.TIER3_LIQUIDATION_LTV_BPS_MIN, LibVaipakam.TIER3_LIQUIDATION_LTV_BPS_MAX);
        if (t1 > t2 || t2 > t3) revert NonMonotoneTierLiquidationLtvBps(t1, t2, t3);
        _requireSound();
        emit TierLiquidationLtvBpsSet(tier1, tier2, tier3);
    }

    /// @notice Set how a liquidation closes a new loan: the closing line
    ///         [PRM-170] and the target of a part sale [PRM-171], in basis
    ///         points of a health factor of 1, and the very small debt
    ///         [PRM-172] in whole units of the numeraire. Zero restores a
    ///         default (0.95, 1.05, and 1,000 or 5,000 on Ethereum).
    /// @dev    0.92 to 0.98, 1.02 to 1.20, 100 to 10,000, and
    ///         {_requireSound}. A loan records its closing line and target
    ///         when it opens.
    function setClosingFigures(uint16 closingLineBps, uint16 closingTargetBps, uint32 verySmallDebt)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.LoanFigureSettings storage f = LibVaipakam.storageSlot().loanFigureSettings;
        f.closingLineBps = closingLineBps;
        f.closingTargetBps = closingTargetBps;
        f.verySmallDebt = verySmallDebt;
        uint16 line = LibVaipakam.cfgClosingLineBps();
        uint16 target = LibVaipakam.cfgClosingTargetBps();
        uint256 small = LibVaipakam.cfgVerySmallDebt() / 1e18;
        _inRange("closingLine", line, LibVaipakam.CLOSING_LINE_BPS_MIN, LibVaipakam.CLOSING_LINE_BPS_MAX);
        _inRange("closingTarget", target, LibVaipakam.CLOSING_TARGET_BPS_MIN, LibVaipakam.CLOSING_TARGET_BPS_MAX);
        _inRange("verySmallDebt", small, LibVaipakam.VERY_SMALL_DEBT_MIN, LibVaipakam.VERY_SMALL_DEBT_MAX);
        _requireSound();
        // The range above keeps it well inside 32 bits.
        emit ClosingFiguresSet(line, target, uint32(small));
    }

    // ─── Setters: the lending limit ──────────────────────────────────────

    /// @notice Set the lending limit [PRM-158]: the most principal open
    ///         priced loans may owe in one asset, in hundredths of a multiple
    ///         of its depth size. Zero restores the default (5x).
    /// @dev    At least 1x, at most 20x and never above the exposure limit
    ///         in force; an exposure limit lowered later binds this one too
    ///         (`LibVaipakam.cfgLendingLimitX100`).
    function setLendingLimit(uint16 limitX100) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        uint16 exposure = LibVaipakam.cfgExposureLimitX100();
        uint16 most = exposure < LibVaipakam.LENDING_LIMIT_X100_MAX ? exposure : LibVaipakam.LENDING_LIMIT_X100_MAX;
        if (limitX100 != 0) _inRange("lendingLimit", limitX100, 100, most);
        LibVaipakam.storageSlot().loanFigureSettings.lendingLimitX100 = limitX100;
        emit LendingLimitSet(LibVaipakam.cfgLendingLimitX100());
    }

    // ─── Reads ───────────────────────────────────────────────────────────

    /// @notice Every tier's ceiling and peer haircut in force. The default
    ///         caps are in `ConfigFacet.getDepthTierConfigBundle`; the cap a
    ///         loan would use now is
    ///         `CollateralConcentrationFacet.newLoanFigures`.
    function getTierLtvParams()
        external
        view
        returns (
            uint16 tier1CeilBps, uint16 tier1HaircutBps,
            uint16 tier2CeilBps, uint16 tier2HaircutBps,
            uint16 tier3CeilBps, uint16 tier3HaircutBps
        )
    {
        tier1CeilBps = LibVaipakam.tierLtvCeilBps(1);
        tier1HaircutBps = LibVaipakam.tierLtvHaircutBps(1);
        tier2CeilBps = LibVaipakam.tierLtvCeilBps(2);
        tier2HaircutBps = LibVaipakam.tierLtvHaircutBps(2);
        tier3CeilBps = LibVaipakam.tierLtvCeilBps(3);
        tier3HaircutBps = LibVaipakam.tierLtvHaircutBps(3);
    }

    /// @notice Every tier's liquidation line in force. A loan's own line is
    ///         the one it recorded when it opened.
    function getTierLiquidationLtvBps()
        external
        view
        returns (uint256 tier1, uint256 tier2, uint256 tier3)
    {
        tier1 = LibVaipakam.cfgTier1LiquidationLtvBps();
        tier2 = LibVaipakam.cfgTier2LiquidationLtvBps();
        tier3 = LibVaipakam.cfgTier3LiquidationLtvBps();
    }

    /// @notice The other settings in force, a default where none is set. The
    ///         very small debt is in 1e18 numeraire.
    function getLoanFigureSettings()
        external
        view
        returns (
            uint16 capLineMarginBps,
            uint16 leastCapBps,
            uint16 lendingLimitX100,
            uint16 closingLineBps,
            uint16 closingTargetBps,
            uint256 verySmallDebt
        )
    {
        capLineMarginBps = uint16(LibVaipakam.cfgCapLineMarginBps());
        leastCapBps = uint16(LibVaipakam.cfgLeastCapBps());
        lendingLimitX100 = LibVaipakam.cfgLendingLimitX100();
        closingLineBps = LibVaipakam.cfgClosingLineBps();
        closingTargetBps = LibVaipakam.cfgClosingTargetBps();
        verySmallDebt = LibVaipakam.cfgVerySmallDebt();
    }

    // ─── Internal ────────────────────────────────────────────────────────

    /// @dev One tier's ceiling and haircut, checked and written.
    function _writeTierLtvParams(uint8 tier, uint16 ceilBps, uint16 haircutBps) private {
        if (ceilBps == 0) revert TierLtvCeilZero(tier);
        if (ceilBps > LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL) {
            revert TierLtvCeilTooHigh(tier, ceilBps, LibVaipakam.MAX_TIER_INIT_LTV_BPS_CEIL);
        }
        if (haircutBps > TIER_LTV_HAIRCUT_CEIL_BPS) revert TierLtvHaircutTooHigh(tier, haircutBps);
        LibVaipakam.storageSlot().tierLtvParams[tier] =
            LibVaipakam.TierLtvParams({retiredFloorBps: 0, ceilBps: ceilBps, haircutBps: haircutBps});
    }

    /// @dev The whole set, on the values in force: every tier's default cap
    ///      is at most its ceiling (PRM-071); every default cap, ceiling and
    ///      the least cap lie below their line by the margin (PRC-618); the
    ///      least cap lies below every default cap
    ///      (PRM-083); and the highest line over the closing line is at most
    ///      94% (PRM-170).
    function _requireSound() private view {
        uint256 margin = LibVaipakam.cfgCapLineMarginBps();
        uint256 least = LibVaipakam.cfgLeastCapBps();
        // Lines do not fall with depth, so tier 1 has the lowest and the
        // last tier the highest.
        _requireBelow(0, least, LibVaipakam.cfgTierLiquidationLtvBps(1) - margin);
        for (uint8 t = 1; t <= LibVaipakam.MAX_LIQUIDITY_TIER; ++t) {
            uint256 most = LibVaipakam.cfgTierLiquidationLtvBps(t) - margin;
            uint256 cap = LibVaipakam.cfgTierMaxInitLtvBps(t);
            uint256 ceiling = LibVaipakam.tierLtvCeilBps(t);
            _requireBelow(t, cap, most);
            _requireBelow(t, ceiling, most);
            if (cap > ceiling) revert TierCapAboveCeiling(t, cap, ceiling);
            if (least >= cap) {
                revert IVaipakamErrors.ParameterOutOfRange(
                    bytes32("leastCap"), least, LibVaipakam.LEAST_CAP_BPS_MIN, cap - 1
                );
            }
        }
        uint256 highest = LibVaipakam.cfgTierLiquidationLtvBps(LibVaipakam.MAX_LIQUIDITY_TIER);
        uint256 closing = LibVaipakam.cfgClosingLineBps();
        if (highest * LibVaipakam.BASIS_POINTS > closing * LibVaipakam.CLOSING_LTV_BPS_MAX) {
            revert ClosingLineTooLow(closing, highest);
        }
    }

    function _requireBelow(uint8 tier, uint256 capBps, uint256 mostBps) private pure {
        if (capBps > mostBps) revert CapAboveLineLessMargin(tier, capBps, mostBps);
    }

    function _requireLine(uint256 line, uint256 least, uint256 most) private pure {
        if (line < least) revert TierLiquidationLtvBpsTooLow(line, least);
        if (line > most) revert TierLiquidationLtvBpsTooHigh(line, most);
    }

    function _inRange(bytes32 name, uint256 value, uint256 least, uint256 most) private pure {
        if (value < least || value > most) {
            revert IVaipakamErrors.ParameterOutOfRange(name, value, least, most);
        }
    }
}
