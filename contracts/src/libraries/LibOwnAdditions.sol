// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibOwnAdditions
 * @author Vaipakam Developer Team
 * @notice What a vault's owner added to it from their own wallet within the
 *         last 24 hours, per ERC-20 and in the token's own units. Taking
 *         that money out again is not a run on the platform, so it draws
 *         nothing from all vaults' room for the asset
 *         ({LibOutflowLimiter}); the threshold and the vault's own room bind
 *         it as any other.
 * @dev    Written by `VaultDepositoryFacet.depositToVault` alone, with the
 *         amount that measurably arrived: never by a claim, a refund, a
 *         payout, or a balance found in the vault. Each unit counts once: a
 *         withdrawal takes it off when it is asked, the oldest first, and a
 *         cancelled one does not bring it back.
 *         One word per hour, 24 of them: the hour in the top 48 bits, the
 *         amount below. An addition is counted for more than 23 hours and
 *         less than 24, so never past the limit's window.
 */
library LibOwnAdditions {
    uint256 private constant HOURS = 24;
    uint256 private constant AMOUNT_BITS = 208;
    uint256 private constant AMOUNT_MAX = (1 << AMOUNT_BITS) - 1;

    /// @notice Record `amount` of `asset` that arrived in `account`'s vault
    ///         from the owner's own wallet.
    function add(address account, address asset, uint256 amount) internal {
        LibVaipakam.OwnAdditions storage o = LibVaipakam.storageSlot().ownAdditions[account][asset];
        uint256 nowH = block.timestamp / 1 hours;
        uint256 w = o.byHour[nowH % HOURS];
        uint256 v = (w >> AMOUNT_BITS == nowH ? w & AMOUNT_MAX : 0) + amount;
        if (v > AMOUNT_MAX) v = AMOUNT_MAX;
        o.byHour[nowH % HOURS] = (nowH << AMOUNT_BITS) | v;
        o.lastHour = uint64(nowH);
    }

    /// @notice How much of `upTo` is `account`'s own recent addition.
    function available(address account, address asset, uint256 upTo) internal view returns (uint256 found) {
        LibVaipakam.OwnAdditions storage o = LibVaipakam.storageSlot().ownAdditions[account][asset];
        uint256 nowH = block.timestamp / 1 hours;
        if (nowH >= uint256(o.lastHour) + HOURS) return 0;
        for (uint256 i; i < HOURS && found < upTo; ++i) {
            uint256 w = o.byHour[i];
            if (nowH < (w >> AMOUNT_BITS) + HOURS) found += w & AMOUNT_MAX;
        }
        if (found > upTo) found = upTo;
    }

    /// @notice Take off `amount`, at most what {available} just answered,
    ///         the oldest first.
    function take(address account, address asset, uint256 amount) internal {
        if (amount == 0) return;
        LibVaipakam.OwnAdditions storage o = LibVaipakam.storageSlot().ownAdditions[account][asset];
        uint256 nowH = block.timestamp / 1 hours;
        for (uint256 back = HOURS; back > 0 && amount > 0; --back) {
            // An hour before the clock began holds nothing.
            if (nowH + 1 < back) continue;
            uint256 h = nowH + 1 - back;
            uint256 w = o.byHour[h % HOURS];
            if (w >> AMOUNT_BITS != h) continue;
            uint256 v = w & AMOUNT_MAX;
            uint256 part = v < amount ? v : amount;
            o.byHour[h % HOURS] = (h << AMOUNT_BITS) | (v - part);
            amount -= part;
        }
    }
}
