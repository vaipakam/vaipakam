// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title LibBasketMath
 * @author Vaipakam Developer Team
 * @notice #4537 A2 — the arithmetic of a basket's value (design section 3.2),
 *         on figures the caller has already read: each leg's guarded value in
 *         the numeraire (1e18), its liquidity tier, its opening cap and its
 *         liquidation line. No reads, so the contract side and the off-chain
 *         twin (`packages/lib/src/basketValue.ts`) can be checked figure for figure.
 *
 *         Borrowing power: each leg counts its value times its own opening
 *         cap, and the weakest-leg limit applies tier by tier, from the
 *         deepest tier present down: each tier's legs count at most
 *         W / (1 - W) times what the tiers above it count. The deepest tier
 *         counts whole, so where every leg is in one tier the limit does not
 *         bind. A leg in a lower tier never lifts the limit on a deeper one.
 *
 *         Coverable value (what the health factor reads): each leg's value
 *         times its own liquidation line, summed. The weakest-leg limit does
 *         not apply to it.
 *
 * @dev    Rounding follows the numeraire rule for a collateral figure: every
 *         product is floored, and each tier's room is floored in wei. A tier
 *         is a rank, a higher number being a deeper tier; only the order
 *         matters.
 */
library LibBasketMath {
    uint256 internal constant BPS = 10_000;

    /// @notice One tier's part of the borrowing power, deepest first.
    /// @param tier    The tier rank.
    /// @param part    Its legs' capped values summed, before the limit.
    /// @param counted What it counts: its part, or its room if lower.
    struct TierFigure {
        uint8 tier;
        uint256 part;
        uint256 counted;
    }

    /// @notice The borrowing power of legs with `values`, `tiers` and opening
    ///         `capsBps`, under weakest-leg share `shareBps`.
    /// @return power    The sum of what each tier counts.
    /// @return uncapped Every leg's capped value summed, with no limit.
    /// @return figures  One entry per tier present, deepest first.
    function borrowingPower(
        uint256[] memory values,
        uint8[] memory tiers,
        uint16[] memory capsBps,
        uint256 shareBps
    ) internal pure returns (uint256 power, uint256 uncapped, TierFigure[] memory figures) {
        uint256 n = values.length;
        // The distinct tiers, deepest first (n is two or three).
        uint8[] memory order = new uint8[](n);
        uint256 k;
        for (uint256 i; i < n; ++i) {
            uint8 t = tiers[i];
            bool seen;
            for (uint256 j; j < k; ++j) {
                if (order[j] == t) seen = true;
            }
            if (seen) continue;
            uint256 at = k;
            while (at > 0 && order[at - 1] < t) {
                order[at] = order[at - 1];
                --at;
            }
            order[at] = t;
            ++k;
        }
        figures = new TierFigure[](k);
        for (uint256 i; i < n; ++i) {
            uint256 capped = values[i] * capsBps[i] / BPS;
            uncapped += capped;
            for (uint256 j; j < k; ++j) {
                if (order[j] == tiers[i]) {
                    figures[j].part += capped;
                    break;
                }
            }
        }
        // `power` is what the tiers above the one being read count, together.
        for (uint256 j; j < k; ++j) {
            TierFigure memory f = figures[j];
            f.tier = order[j];
            uint256 room = j == 0 ? f.part : power * shareBps / (BPS - shareBps);
            f.counted = f.part < room ? f.part : room;
            power += f.counted;
        }
    }

    /// @notice What legs with `values` and liquidation lines `linesBps` can
    ///         cover: each leg's value times its own line, floored, summed.
    function coverable(uint256[] memory values, uint16[] memory linesBps) internal pure returns (uint256 sum) {
        for (uint256 i; i < values.length; ++i) {
            sum += values[i] * linesBps[i] / BPS;
        }
    }

    /// @notice The health factor (1e18) of `cover` against `debtValue`:
    ///         floored, and the largest figure when there is no debt, as a
    ///         single-asset loan with no borrow reads.
    function healthFactor(uint256 cover, uint256 debtValue) internal pure returns (uint256) {
        if (debtValue == 0) return type(uint256).max;
        return cover * 1e18 / debtValue;
    }
}
