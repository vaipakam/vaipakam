// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibPriorityRouting} from "../libraries/LibPriorityRouting.sol";
import {LibServiceCapacity} from "../libraries/LibServiceCapacity.sol";
import {LibIntentTerms} from "../libraries/LibIntentTerms.sol";
import {LibMetricsTypes} from "../libraries/LibMetricsTypes.sol";
import {LibMarketLedger} from "../libraries/LibMarketLedger.sol";
import {LibScanPage} from "../libraries/LibScanPage.sol";
import {LibAssetKind} from "../libraries/LibAssetKind.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {LenderIntentFacet} from "./LenderIntentFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibLiquidityRead} from "../libraries/LibLiquidityRead.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/**
 * @title LenderIntentViewFacet
 * @author Vaipakam Developer Team
 * @notice The read side of the standing lender intent (#393): one intent's
 *         terms, its live principal, its priority-routing snapshot, and the
 *         feeds: the funded lending balances for the keeper's fill pass and
 *         the slots each one serves (#3811), the intent loans a keeper can
 *         roll or re-commit, and one owner's intents for the app.
 * @dev    Split off {LenderIntentFacet} along its read / write seam, which
 *         had passed EIP-170. Every mutator
 *         stays on {LenderIntentFacet}. View-only, so this facet holds no
 *         guard, pause or role state.
 */
contract LenderIntentViewFacet {
    using EnumerableSet for EnumerableSet.Bytes32Set;
    using EnumerableSet for EnumerableSet.UintSet;

    /// @notice #2550 — the priority-routing state of `owner`'s intent for the pair,
    ///         and what a fill by `solver` (initiated by `initiator`) would do with
    ///         it right now: whether the solver's capacity covers the fill, and
    ///         whether a capacity refusal would instead be lifted by one of the
    ///         owner's credits. A BLOCK-STATE SNAPSHOT: capacity accrues, other fills
    ///         spend it, and the owner may spend a credit or change the opt-in before
    ///         a fill is mined; the mined `IntentPriorityFill` event is the
    ///         authoritative record that a credit was spent.
    /// @return enabled         The intent is opted in.
    /// @return credits         The owner's unspent priority credits.
    /// @return capacityCovers  The solver's capacity covers the fill (or the limiter is dark).
    /// @return creditUnlocks   The fill would be refused for capacity but goes through on a credit.
    function getLenderIntentPriority(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        address solver,
        address initiator
    ) external view returns (bool enabled, uint256 credits, bool capacityCovers, bool creditUnlocks) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        enabled = s.lenderIntentPriority[owner][lendingAsset][collateralAsset][slot];
        credits = s.perkCredits[owner][LibPriorityRouting.PERK_ID];
        capacityCovers = LibServiceCapacity.fillCovered(s, solver, initiator);
        creditUnlocks = !capacityCovers && LibPriorityRouting.covers(s, owner, lendingAsset, collateralAsset, slot);
    }

    /// @notice #3934 (K3) — a slot's "lend again what comes back": the value in
    ///         effect, and whether the owner chose it (`chosen`) or it is the
    ///         default (on when the slot has no end date, off when it has one).
    ///         While it is on, anyone may run the roll and the re-commit for the
    ///         slot's loans; the slot owner always may. A basket slot
    ///         (`collateralAsset` zero, #4537) reads off: its loans are not
    ///         rolled or re-committed in v1.
    function getRelendReturns(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) external view returns (bool enabled, bool chosen) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        chosen = s.relendReturns[owner][lendingAsset][collateralAsset][slot] != LibIntentTerms.RELEND_UNSET;
        enabled = LibIntentTerms.relendOn(s, owner, lendingAsset, collateralAsset, slot);
    }

    /// @notice The one admission rule for what a slot names, pair slot and
    ///         basket slot alike: the lending asset is an ERC-20 (it does not
    ///         answer as an NFT), is not priced by an exchange rate, and is
    ///         priced now, with the smallest fill worth at least the governed
    ///         floor; a pair slot's collateral is an ERC-20 and is priced now.
    ///         Returns when the slot may be set; reverts otherwise.
    /// @dev    `LenderIntentFacet.setLenderIntent` and
    ///         `BasketSlotFacet.setBasketSlot` self-call it, so refresh those
    ///         facets with this one. A view: it reads and holds nothing.
    ///
    ///         Both legs of a pair are priced by the one shared value rule:
    ///         every fill is sized from the lender's loan-to-value ceiling,
    ///         which needs both prices, so a slot on an unpriced leg could
    ///         never fill. The collateral is valued at one base unit only to
    ///         run the rule's refusals. The smallest fill's floor is also the
    ///         least money each balance in the keeper's feed locks (#3811), so
    ///         one-unit slots cannot enter it. Asked when a slot is set: a
    ///         later price move does not evict it, and a re-set asks again.
    /// @param lendingAsset    The asset the slot lends.
    /// @param collateralAsset The pair slot's collateral asset, or zero for a
    ///                        basket slot, whose assets
    ///                        `BasketFacet.requireBasketLegsAdmitted` checks.
    /// @param minFillAmount   The slot's smallest fill.
    /// @return lendingLiquidity    The lending asset's standing now, which the
    ///                             slot records as what its owner agrees to.
    /// @return collateralLiquidity The collateral's; Liquid for a basket slot.
    function requireSlotAdmitted(address lendingAsset, address collateralAsset, uint256 minFillAmount)
        external
        view
        returns (LibVaipakam.LiquidityStatus lendingLiquidity, LibVaipakam.LiquidityStatus collateralLiquidity)
    {
        LibPriceGuard.requireNotRatePricedLending(lendingAsset); // #3683
        LibAssetKind.requireFungible(lendingAsset);
        NumeraireValueFacet values = NumeraireValueFacet(address(this));
        if (collateralAsset != address(0)) {
            LibAssetKind.requireFungible(collateralAsset);
            values.getNumeraireValue(collateralAsset, 1, false);
        }
        uint256 value = values.getNumeraireValue(lendingAsset, minFillAmount, false);
        uint256 minimum = LibVaipakam.cfgMinIntentFillNumeraire();
        if (value < minimum) revert LenderIntentFacet.LenderIntentFillBelowMinimum(value, minimum);
        lendingLiquidity = LibLiquidityRead.classOf(lendingAsset, true);
        if (collateralAsset != address(0)) collateralLiquidity = LibLiquidityRead.classOf(collateralAsset, true);
    }

    /// @notice Read a standing intent. `active == false` ⇒ none / cancelled.
    /// @dev    #4537 — `collateralAsset` zero reads the owner's BASKET slot on
    ///         `lendingAsset` (its accepted assets and caps are on
    ///         `BasketSlotFacet.getBasketSlot`); a basket slot's
    ///         `maxInitLtvBps` is always zero.
    function getLenderIntent(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) external view returns (LibVaipakam.LenderIntent memory) {
        return LibVaipakam.intentAt(LibVaipakam.storageSlot(), owner, lendingAsset, collateralAsset, slot);
    }

    /// @notice Aggregate LIVE principal currently out from `owner`'s intent on
    ///         the `(lendingAsset, collateralAsset)` pair — the figure
    ///         `matchIntent` checks against `maxExposure` (#393 v1-b). Keyed by
    ///         the full intent. Since #3714 it is exactly the outstanding
    ///         principal of the open loans the intent holds: it falls as
    ///         principal is repaid and drops to nothing when a loan closes,
    ///         not at the lender's claim.
    function getLenderIntentLivePrincipal(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) external view returns (uint256) {
        return LibVaipakam.storageSlot().lenderIntentLivePrincipal[owner][
            lendingAsset
        ][collateralAsset][slot];
    }

    /// @notice #3811 — the keeper feed: a page of the lending balances that
    ///         can fund a fill now, each with its owner and asset. A balance
    ///         is listed while its owner has an active slot on the asset and
    ///         it is at least the smallest fill of those slots, so a listing
    ///         needs real money. {getOwnerAssetSlots} returns the slots of
    ///         one row.
    /// @dev    The set is swap-pop unstable across changes, so page over a
    ///         single block's snapshot. O(limit) reads.
    /// @return rows  The page.
    /// @return total The number of listed balances at this block.
    function getFundedBalances(uint256 offset, uint256 limit)
        external
        view
        returns (LibMetricsTypes.FundedBalance[] memory rows, uint256 total)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        total = s.fundedBalanceKeys.length();
        (uint256 start, uint256 end) = LibScanPage.window(total, offset, limit);
        uint256 n = end - start;
        rows = new LibMetricsTypes.FundedBalance[](n);
        for (uint256 i; i < n; ++i) {
            LibVaipakam.BalanceKey storage k = s.balanceKeyTuple[s.fundedBalanceKeys.at(start + i)];
            rows[i] = LibMetricsTypes.FundedBalance({
                owner: k.owner,
                lendingAsset: k.lendingAsset,
                balance: s.lendingBalance[k.owner][k.lendingAsset],
                activeSlots: s.assetSlotKeys[k.owner][k.lendingAsset].length
            });
        }
    }

    /// @notice #3811 — `owner`'s active slots on `lendingAsset`, across
    ///         pairs (at most the governed limit, 16 by default), each with
    ///         what it could fill now: the lesser of its unused exposure and
    ///         the owner's lending balance, zero below its smallest fill or
    ///         once its fill window has closed. Every row draws on the same
    ///         balance, and the first fill is served: after one fill the
    ///         others see the reduced balance.
    function getOwnerAssetSlots(address owner, address lendingAsset)
        external
        view
        returns (LibMetricsTypes.LenderIntentSummary[] memory slots)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        bytes32[] storage keys = s.assetSlotKeys[owner][lendingAsset];
        uint256 n = keys.length;
        uint256 balance = s.lendingBalance[owner][lendingAsset];
        slots = new LibMetricsTypes.LenderIntentSummary[](n);
        for (uint256 i; i < n; ++i) {
            LibVaipakam.IntentKey memory key = s.intentKeyTuple[keys[i]];
            slots[i] = _summary(s, key, balance);
        }
    }

    /// @notice #625 WI-2c — paginated view (on this facet since #3618) of the
    ///         intent-originated loans a keeper can act on for the owner:
    ///         fully-repaid loans to AUTO-ROLL (`rollIntentLoan`, `open = false`)
    ///         and, since #3629, open loans with payments held for the lender
    ///         position to re-commit (`recommitHeldToIntent`, `open = true`).
    ///         Pages the `activeIntentLoans` registry (every live intent loan)
    ///         and keeps only rows whose intent can still take capital (active,
    ///         and inside its lend-until time, #3618), keyed off each loan's
    ///         `intentOrigin` (so a sold lender position is still surfaced; the
    ///         step then rejects it; since #3934 the step is open to anyone while
    ///         the slot's `getRelendReturns` setting is on, the owner always).
    /// @param  offset / limit  Window over the registry. `total` is the FULL
    ///         registry size; the keeper pages until `offset >= total`,
    ///         accumulating the rows each page yields.
    /// @return loans  The candidates within `[offset, offset+limit)`.
    /// @return total  The registry size, for pagination.
    function getRollableIntentLoans(uint256 offset, uint256 limit)
        external
        view
        returns (
            LibMetricsTypes.RollableIntentLoan[] memory loans,
            uint256 total
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        total = s.activeIntentLoans.length();
        if (offset >= total) {
            return (new LibMetricsTypes.RollableIntentLoan[](0), total);
        }
        (, uint256 endExcl) = LibScanPage.window(total, offset, limit);
        uint256 window = endExcl - offset;
        // Filter to Repaid (the roll candidates); over-allocate to the window,
        // then truncate to the matched count.
        LibMetricsTypes.RollableIntentLoan[] memory buf =
            new LibMetricsTypes.RollableIntentLoan[](window);
        uint256 n = 0;
        for (uint256 i = 0; i < window; i++) {
            uint256 loanId = s.activeIntentLoans.at(offset + i);
            LibVaipakam.LoanStatus st = s.loans[loanId].status;
            uint256 held = s.heldForLender[loanId];
            bool open = st == LibVaipakam.LoanStatus.Active;
            if (open ? held == 0 : st != LibVaipakam.LoanStatus.Repaid) continue;
            LibVaipakam.IntentOrigin memory io = s.intentOrigin[loanId];
            // #3618 — skip a loan whose intent can no longer take the roll
            // (cancelled, or its lend-until time leaves no room for another
            // loan): `rollIntentLoan` would refuse it, and it settles through
            // the normal claim.
            // #4537 — a basket slot's loan is never rolled in version 1
            // (`rollIntentLoan` refuses it by name); it settles through the
            // normal claim.
            if (io.collateralAsset == address(0)) continue;
            LibVaipakam.LenderIntent storage intent =
                LibVaipakam.intentAt(s, io.owner, io.lendingAsset, io.collateralAsset, io.slot);
            if (!intent.active || !LibIntentTerms.windowOpen(intent)) continue;
            buf[n] = LibMetricsTypes.toRollableIntentLoan(loanId, io, open, held);
            n++;
        }
        loans = new LibMetricsTypes.RollableIntentLoan[](n);
        for (uint256 i = 0; i < n; i++) {
            loans[i] = buf[i];
        }
    }

    /// @notice #755 — paginated view of a single lender's active standing
    ///         intents across pairs and assets, so the dapp can list and manage
    ///         them in one place. Since #3811 a slot holds no money, so a slot
    ///         leaves the registry when it is switched off; each row's
    ///         `couldFill` reads the owner's lending balance in its asset, which
    ///         all the owner's slots on that asset share
    ///         (`LendingBalanceFacet.getOwnerLendingAssets` lists the balances).
    /// @dev    Returns a per-owner wrapper type ({OwnerLenderIntentSummary}),
    ///         NOT the shared {LenderIntentSummary} the global feed returns, so
    ///         adding the `active` flag here can't perturb that feed's ABI.
    /// @param  owner   The lender whose standing intents to list.
    /// @param  offset  Start index into the owner's intent set.
    /// @param  limit   Maximum rows to return from `offset`.
    /// @return intents The owner's intents within `[offset, offset+limit)`.
    /// @return total   The owner's total intent count, for pagination.
    function getLenderIntentsByOwner(
        address owner,
        uint256 offset,
        uint256 limit
    )
        external
        view
        returns (
            LibMetricsTypes.OwnerLenderIntentSummary[] memory intents,
            uint256 total
        )
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        EnumerableSet.Bytes32Set storage keys = s.ownerIntentKeys[owner];
        total = keys.length();
        if (offset >= total) {
            return (new LibMetricsTypes.OwnerLenderIntentSummary[](0), total);
        }
        (, uint256 endExcl) = LibScanPage.window(total, offset, limit);
        uint256 size = endExcl - offset;
        intents = new LibMetricsTypes.OwnerLenderIntentSummary[](size);
        for (uint256 i = 0; i < size; i++) {
            LibVaipakam.IntentKey memory key =
                s.intentKeyTuple[keys.at(offset + i)];
            LibMetricsTypes.LenderIntentSummary memory row =
                _summary(s, key, s.lendingBalance[key.owner][key.lendingAsset]);
            intents[i] = LibMetricsTypes.OwnerLenderIntentSummary({
                intent: row,
                active: LibVaipakam.intentAt(s, key.owner, key.lendingAsset, key.collateralAsset, key.slot).active
            });
        }
    }

    /// @dev One slot's row, sized against its owner's `balance`.
    function _summary(LibVaipakam.Storage storage s, LibVaipakam.IntentKey memory key, uint256 balance)
        private
        view
        returns (LibMetricsTypes.LenderIntentSummary memory)
    {
        LibVaipakam.LenderIntent storage intent =
            LibVaipakam.intentAt(s, key.owner, key.lendingAsset, key.collateralAsset, key.slot);
        uint256 live = s.lenderIntentLivePrincipal[key.owner][key.lendingAsset][key.collateralAsset][key.slot];
        uint256 could = LibIntentTerms.windowOpen(intent) ? LibMarketLedger.slotCouldFill(intent, live, balance) : 0;
        return LibMetricsTypes.toLenderIntentSummary(key, intent, live, could);
    }
}
