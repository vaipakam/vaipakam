// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibMarketLedger} from "./LibMarketLedger.sol";

/**
 * @title  LibLendingBalance
 * @notice #3811 (LendingBalanceDesign §3) — the registries around a lender's
 *         one lending balance per lending asset:
 *         - the owner's list of ACTIVE Auto-lend slots on the asset, across
 *           every pair, bounded by {maxSlotsPerAsset};
 *         - the smallest fill among those slots (the balance's floor), kept
 *           in the lender's ledger record;
 *         - the keeper feed of funded balances: a balance is listed while its
 *           owner has an active slot on the asset and the balance is at least
 *           the floor, so a listing still needs real money;
 *         - the owner's own list of lending assets that carry a balance or an
 *           active slot.
 *         The balance itself is written only by `LibEncumbrance`'s two
 *         writers, and the ledger figures only by `LibMarketLedger`.
 * @dev    Every writer of a slot's `active` flag or `minFillAmount` calls
 *         {syncSlot}; every writer of a balance calls {syncFeed}. Both
 *         are idempotent.
 */
library LibLendingBalance {
    using EnumerableSet for EnumerableSet.Bytes32Set;
    using EnumerableSet for EnumerableSet.AddressSet;

    /// @dev Defaults and bounds of the two governed limits (§3.3).
    uint8 internal constant DEFAULT_MAX_SLOTS_PER_ASSET = 16;
    uint8 internal constant MIN_MAX_SLOTS_PER_ASSET = 8;
    uint8 internal constant MAX_MAX_SLOTS_PER_ASSET = 32;
    uint8 internal constant DEFAULT_MAX_CLOSING_DAYS = 4;
    uint8 internal constant MIN_MAX_CLOSING_DAYS = 2;
    uint8 internal constant MAX_MAX_CLOSING_DAYS = 4; // == LibVaipakam.LEDGER_DAY_SLOTS

    /// @notice Setting the slot would make more active slots on the lending
    ///         asset than the owner may have.
    error LendingSlotLimitReached(address owner, address lendingAsset, uint256 limit);
    /// @notice Setting the slot would give the owner's active slots on the
    ///         lending asset more distinct closing days than allowed.
    error LendingClosingDayLimitReached(address owner, address lendingAsset, uint256 limit);

    /// @notice #4163 — money arrived in `owner`'s lending balance in
    ///         `lendingAsset` and moved the balance's waiting-since time:
    ///         `added` joined `balance - added` that was already waiting, and
    ///         `waitingSince` is now their weighted average (rounded up).
    /// @custom:event-category state-change/lending-balance
    event LendingBalanceWaitingSince(
        address indexed owner,
        address indexed lendingAsset,
        uint256 added,
        uint256 balance,
        uint64 waitingSince
    );

    /// @notice #4163 — a fill lent from an Auto-lend slot, and how long the
    ///         lent money had waited: `waitingSince` is the later of the
    ///         lending balance's waiting-since time and the time the slot's
    ///         terms were last set (a slot re-set counts from then).
    /// @custom:event-category state-change/lending-balance
    event SlotFillWaitingSince(
        uint256 indexed loanId,
        address indexed lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint64 waitingSince
    );

    /// @dev The key of one (owner, lending asset) balance in the feed.
    function balanceKeyHash(address owner, address lendingAsset) internal pure returns (bytes32) {
        return keccak256(abi.encode(owner, lendingAsset));
    }

    function maxSlotsPerAsset() internal view returns (uint256) {
        uint8 v = LibVaipakam.storageSlot().cfgMaxSlotsPerAsset;
        return v == 0 ? DEFAULT_MAX_SLOTS_PER_ASSET : v;
    }

    function maxClosingDays() internal view returns (uint256) {
        uint8 v = LibVaipakam.storageSlot().cfgMaxClosingDays;
        return v == 0 ? DEFAULT_MAX_CLOSING_DAYS : v;
    }

    /// @notice Refuse a slot about to be set active with lend-until time
    ///         `lendUntil` if it would break either limit. Run BEFORE the new
    ///         terms are written; the slot itself, if already listed, is
    ///         counted once with its new day.
    function requireRoomForSlot(address owner, address lendingAsset, bytes32 ik, uint64 lendUntil) internal view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32[] storage list = s.assetSlotKeys[owner][lendingAsset];
        uint256 n = list.length;
        bool listed = s.assetSlotPos[ik] != 0;
        if (!listed && n + 1 > maxSlotsPerAsset()) {
            revert LendingSlotLimitReached(owner, lendingAsset, maxSlotsPerAsset());
        }
        uint64 today = LibMarketLedger.today();
        uint64 newDay = LibMarketLedger.closingDay(lendUntil);
        uint64[] memory seen = new uint64[](MAX_MAX_CLOSING_DAYS + 1);
        uint256 count;
        if (newDay != 0) seen[count++] = newDay;
        for (uint256 i; i < n; ++i) {
            bytes32 k = list[i];
            if (k == ik) continue;
            LibVaipakam.IntentKey storage t = s.intentKeyTuple[k];
            uint64 d = LibMarketLedger.closingDay(
                LibVaipakam.intentAt(s, t.owner, t.lendingAsset, t.collateralAsset, t.slot).lendUntil
            );
            if (d == 0 || d < today) continue;
            bool found;
            for (uint256 j; j < count; ++j) {
                if (seen[j] == d) {
                    found = true;
                    break;
                }
            }
            if (!found) {
                if (count == MAX_MAX_CLOSING_DAYS) {
                    revert LendingClosingDayLimitReached(owner, lendingAsset, maxClosingDays());
                }
                seen[count++] = d;
            }
        }
        if (count > maxClosingDays()) revert LendingClosingDayLimitReached(owner, lendingAsset, maxClosingDays());
    }

    /// @notice Keep the owner's two lists of active slots (all its slots,
    ///         and those on the lending asset) and the balance's floor in step
    ///         with one slot's `active` flag and smallest fill, then the feed.
    ///         Called after every write of either field. A slot is listed
    ///         while it is active: it holds no money, so a slot switched off
    ///         leaves nothing behind to manage.
    function syncSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32 ik = LibVaipakam.intentKeyHash(owner, lendingAsset, collateralAsset, slot);
        bytes32[] storage list = s.assetSlotKeys[owner][lendingAsset];
        uint256 pos = s.assetSlotPos[ik];
        if (LibVaipakam.intentAt(s, owner, lendingAsset, collateralAsset, slot).active) {
            s.ownerIntentKeys[owner].add(ik);
            if (pos == 0) {
                list.push(ik);
                s.assetSlotPos[ik] = list.length;
                s.intentKeyTuple[ik] = LibVaipakam.IntentKey({
                    owner: owner,
                    lendingAsset: lendingAsset,
                    collateralAsset: collateralAsset,
                    slot: slot
                });
            }
        } else {
            s.ownerIntentKeys[owner].remove(ik);
            if (pos != 0) {
                uint256 last = list.length;
                if (pos != last) {
                    bytes32 moved = list[last - 1];
                    list[pos - 1] = moved;
                    s.assetSlotPos[moved] = pos;
                }
                list.pop();
                delete s.assetSlotPos[ik];
            }
        }
        // The floor: the smallest fill among the active slots (0 = none).
        uint256 floor;
        for (uint256 i; i < list.length; ++i) {
            LibVaipakam.IntentKey storage t = s.intentKeyTuple[list[i]];
            uint256 m = LibVaipakam.intentAt(s, t.owner, t.lendingAsset, t.collateralAsset, t.slot).minFillAmount;
            if (floor == 0 || m < floor) floor = m;
        }
        s.lenderLedger[owner][lendingAsset].floor = floor > type(uint128).max ? type(uint128).max : uint128(floor);
        syncFeed(owner, lendingAsset);
    }

    /// @notice #4163 — move `owner`'s waiting-since time in `lendingAsset`
    ///         for `added` arriving on top of `before` already waiting: the
    ///         weighted average of the two times, rounded up so a wait is
    ///         never overstated; `now` when nothing was waiting. Called only
    ///         by the balance's one increase writer
    ///         (`LibEncumbrance.lienLendingBalance`); a draw or a withdrawal
    ///         never moves it, so a part fill keeps the rest's place.
    function noteArrival(address owner, address lendingAsset, uint256 before, uint256 added) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 was = s.lendingWaitingSince[owner][lendingAsset];
        uint256 total = before + added;
        uint256 w = block.timestamp;
        if (before != 0 && was != 0) {
            // ceil((before * was + added * now) / total); was <= now always.
            w = (before * was + added * block.timestamp + total - 1) / total;
        }
        s.lendingWaitingSince[owner][lendingAsset] = uint64(w);
        emit LendingBalanceWaitingSince(owner, lendingAsset, added, total, uint64(w));
    }

    /// @notice #4163 — the waiting-since time a fill from slot `slot` states:
    ///         the later of the lending balance's and the slot's terms time.
    function fillWaitingSince(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        internal
        view
        returns (uint64 w)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        w = s.lendingWaitingSince[owner][lendingAsset];
        uint64 t = LibVaipakam.intentAt(s, owner, lendingAsset, collateralAsset, slot).termsSetAt;
        if (t > w) w = t;
    }

    /// @notice List or de-list the balance in the keeper feed and in the
    ///         owner's own list of lending assets. Called after every balance
    ///         write and every slot-list change.
    function syncFeed(address owner, address lendingAsset) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 balance = s.lendingBalance[owner][lendingAsset];
        uint256 slots = s.assetSlotKeys[owner][lendingAsset].length;
        bytes32 bk = balanceKeyHash(owner, lendingAsset);
        if (slots != 0 && balance != 0 && balance >= s.lenderLedger[owner][lendingAsset].floor) {
            if (s.fundedBalanceKeys.add(bk)) {
                s.balanceKeyTuple[bk] = LibVaipakam.BalanceKey({owner: owner, lendingAsset: lendingAsset});
            }
        } else {
            s.fundedBalanceKeys.remove(bk);
        }
        if (slots != 0 || balance != 0) s.ownerLendingAssets[owner].add(lendingAsset);
        else s.ownerLendingAssets[owner].remove(lendingAsset);
    }
}
