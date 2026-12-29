// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "../libraries/LibSettingsVersion.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibVaultLedger} from "../libraries/LibVaultLedger.sol";
import {LibMarketLedger} from "../libraries/LibMarketLedger.sol";

/**
 * @title  MarketLedgerFacet
 * @author Vaipakam Developer Team
 * @notice The instant market's common ledger (InstantMarketDesign §8, amended
 *         by TermAverageAndLinkGuardsDesign §7, #3714, and LendingBalanceDesign
 *         §3.7, #3811): per lending asset, Set aside (the sum of lending
 *         balances), Available (what lenders can lend now: per lender the
 *         lesser of its balance and the open room of its slots) and the Lent
 *         figures; per pair, the Lent figures. It is the one host of every
 *         Auto-lend slot's room, of every lender's share of Available and of
 *         each slot's live principal, and holds the roll that moves the
 *         stored total past expired days.
 * @dev    Its own facet because `LenderIntentFacet` has no EIP-170 room for
 *         the ledger. Every writer of a field the figures read self-calls it,
 *         in the same step:
 *         - {syncSlot}: `LenderIntentFacet` set and cancel (the terms);
 *         - {syncBalance}: every step that moves a lending balance without
 *           touching a slot (`LendingBalanceFacet` add and withdraw,
 *           `LenderIntentFacet` roll and recommit);
 *         - {onSlotFilled}: `LibIntentFill.recordSlotLoan`, inlined in
 *           `OfferMatchIntentFacet`, `InstantFillFacet` and
 *           `InstantTakeoverFacet` (a fill or a takeover into a slot, which
 *           also drew the owner's balance);
 *         - {onSlotReleased}: `LenderIntentFacet.releaseIntentExposure` and
 *           `rollIntentLoan` (a loan leaves its slot);
 *         - {onSlotLoanPrincipal}: `LibMarketLedger.syncLoan`, inlined in every
 *           facet that moves a loan's principal or its place in the active
 *           set (a held loan's outstanding principal moved).
 *         So a slot's live principal is always exactly the outstanding
 *         principal of the loans it holds. Refreshed together with all of
 *         those callers: one refreshed onto a Diamond that does not route
 *         these entries reverts (a hard revert, never a stale figure).
 *
 *         **Bookkeeping never blocks a close-out.** {onSlotLoanPrincipal}
 *         (repayment, default, write-off, liquidation) and {onSlotReleased}
 *         (claim, sale, consolidation, takeover out, roll) treat a loan with
 *         no origin as held by no slot, and every subtraction they reach
 *         stops at zero instead of reverting, so no ledger inconsistency can
 *         refuse a repayment or a claim. Only the opening path
 *         ({onSlotFilled}) refuses.
 */
contract MarketLedgerFacet {
    /// @notice A Diamond-internal entry was called from outside the Diamond.
    error OnlyDiamondInternal();
    /// @notice A fill's loan has no slot origin recorded. Never expected: the
    ///         origin is written just before. Raised on the opening path only,
    ///         rather than guessing a slot; the close-out paths never raise it.
    error SlotOriginMissing(uint256 loanId);

    /// @notice One Auto-lend slot's live principal, as stored after a step
    ///         that may have moved it or the slot's room. Emitted every time
    ///         the slot's share of the ledger is reconciled, which every
    ///         writer of a field it reads does in the same step, so the last
    ///         event for a slot always states its stored live principal. The
    ///         money a slot lends from is its owner's lending balance, stated
    ///         by {LendingBalanceSet} in the same step.
    /// @param owner           The slot's owner.
    /// @param lendingAsset    The asset the slot lends.
    /// @param collateralAsset The collateral asset the slot accepts, or zero
    ///         for a BASKET slot (#4537, `BasketSlotFacet`): never a pair with
    ///         an asset zero.
    /// @param slot            The slot index.
    /// @param loanId          The loan whose move caused it (a fill, a
    ///         release, a principal move inside a repayment, default, claim,
    ///         liquidation or sale), or 0 when no loan moved (the slot's
    ///         terms changed).
    /// @param live            The outstanding principal of the loans the slot
    ///         holds, after the step.
    /// @custom:event-category state-change/market-ledger
    event SlotLedgerSet(
        address indexed owner,
        address indexed lendingAsset,
        address indexed collateralAsset,
        uint8 slot,
        uint256 loanId,
        uint256 live
    );

    /// @notice One lender's lending balance in one asset and the open room of
    ///         its slots on that asset, as stored after a step that may have
    ///         moved either. Emitted every time the lender's share of
    ///         Available is reconciled, so the last event for a balance
    ///         states it. The lender's share of Available today is the lesser
    ///         of the two, or zero when the balance is below the smallest fill
    ///         of every active slot ({getLenderLedger}).
    /// @param owner        The lender.
    /// @param lendingAsset The asset.
    /// @param balance      The lending balance after the step.
    /// @param openRoom     The open room after the step: the unused exposure
    ///         of the lender's active slots on the asset that are inside their
    ///         fill window and have at least their smallest fill of room.
    /// @custom:event-category state-change/market-ledger
    event LendingBalanceSet(address indexed owner, address indexed lendingAsset, uint256 balance, uint256 openRoom);

    // ─── Diamond-internal writers ─────────────────────────────────────────

    /// @notice Reconcile one Auto-lend slot's room with its terms and live
    ///         principal now, and its owner's share of Available.
    /// @dev    Diamond-internal. Idempotent.
    function syncSlot(address owner, address lendingAsset, address collateralAsset, uint8 slot) external {
        _onlyDiamond();
        LibSettingsVersion.markUsed(owner); // VLT-751: every slot write passes here
        _sync(LibVaipakam.storageSlot(), owner, lendingAsset, collateralAsset, slot, 0);
    }

    /// @notice Reconcile one lender's share of Available with its lending
    ///         balance in `lendingAsset` now.
    /// @dev    Diamond-internal. Idempotent.
    function syncBalance(address owner, address lendingAsset) external {
        _onlyDiamond();
        _syncLender(LibVaipakam.storageSlot(), owner, lendingAsset);
    }

    /// @notice `loanId` joined the slot its origin names (a fill opened it or
    ///         a takeover moved it in): its outstanding principal joins the
    ///         slot's live principal and the lent-from-slots figure, and the
    ///         slot's room and its owner's share follow (the fill also drew
    ///         the owner's balance).
    /// @dev    Diamond-internal: `LibIntentFill.recordSlotLoan`, after it
    ///         records the origin.
    function onSlotFilled(uint256 loanId) external {
        _onlyDiamond();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.IntentOrigin storage io = _origin(s, loanId);
        uint256 amount = LibMarketLedger.markFromSlot(s, s.loans[loanId]);
        s.lenderIntentLivePrincipal[io.owner][io.lendingAsset][io.collateralAsset][io.slot] += amount;
        // #3379 B3 part 2c-3b — the owner's vault records the loan its
        // lending balance funded, from what the row gave up for it in this
        // transaction, against the loan's outstanding principal (a purchase
        // below par pays less than that): what a later renewal of the loan's
        // returns may draw on. The record is for this lender position: a loan
        // sold and bought back is a new one.
        LibVaultLedger.lienFunded(
            io.owner,
            io.lendingAsset,
            loanId,
            s.loans[loanId].lenderTokenId,
            io.amount,
            s.loans[loanId].principal
        );
        _sync(s, io.owner, io.lendingAsset, io.collateralAsset, io.slot, loanId);
    }

    /// @notice `loanId` is leaving the slot its origin names (its exposure is
    ///         released): whatever of its principal is still outstanding
    ///         leaves the slot's live principal and the lent-from-slots
    ///         figure, and the slot's room and its owner's share follow.
    /// @dev    Diamond-internal: `LenderIntentFacet.releaseIntentExposure` and
    ///         `rollIntentLoan`, before they delete the origin.
    function onSlotReleased(uint256 loanId) external {
        _onlyDiamond();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.IntentOrigin storage io = s.intentOrigin[loanId];
        uint256 amount = LibMarketLedger.unmarkFromSlot(s, s.loans[loanId]);
        if (io.owner == address(0)) return; // held by no slot: nothing more to move
        // #3379 B3 part 2c-3b — its funding record ends (a roll ended it
        // already, by its renewal).
        LibVaultLedger.lienFundingClosed(io.owner, loanId);
        mapping(uint8 => uint256) storage live =
            s.lenderIntentLivePrincipal[io.owner][io.lendingAsset][io.collateralAsset];
        uint256 l = live[io.slot];
        live[io.slot] = l > amount ? l - amount : 0;
        _sync(s, io.owner, io.lendingAsset, io.collateralAsset, io.slot, loanId);
    }

    /// @notice The outstanding principal a slot's loan counts for moved from
    ///         `from` to `to` (a repayment, a write-off, the loan leaving or
    ///         re-entering the active set): the slot's live principal moves by
    ///         the same amount, and the slot's room and its owner's share
    ///         follow. A loan with no origin recorded is held by no slot, so
    ///         nothing moves.
    /// @dev    Diamond-internal: `LibMarketLedger.syncLoan`, for a loan a slot
    ///         holds.
    function onSlotLoanPrincipal(uint256 loanId, uint256 from, uint256 to) external {
        _onlyDiamond();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.IntentOrigin storage io = s.intentOrigin[loanId];
        // A loan with no origin is held by no slot: a no-op, never a revert,
        // because this runs inside repayments and defaults.
        if (io.owner == address(0)) return;
        mapping(uint8 => uint256) storage live =
            s.lenderIntentLivePrincipal[io.owner][io.lendingAsset][io.collateralAsset];
        uint256 l = live[io.slot];
        live[io.slot] = (l > from ? l - from : 0) + to;
        _sync(s, io.owner, io.lendingAsset, io.collateralAsset, io.slot, loanId);
    }

    /// @notice #3760 — the advance principal a slot has out on loan
    ///         positions moved from `from` to `to` (an advance taken, paid
    ///         from the position, repaid by its holder, or closed short): the
    ///         slot's live principal moves by the same amount, so an advance
    ///         counts toward the slot's exposure until it is repaid, and the
    ///         slot's figures follow, as does the slot owner's vault, whose
    ///         lending balance is owed it (#3379). Saturates, never reverts.
    /// @dev    Diamond-internal: `LenderSideFacet` and `LenderAdvanceFacet`.
    function onSlotAdvance(
        uint256 loanId,
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 from,
        uint256 to
    ) external {
        _onlyDiamond();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        mapping(uint8 => uint256) storage live = s.lenderIntentLivePrincipal[owner][lendingAsset][collateralAsset];
        uint256 l = live[slot];
        live[slot] = (l > from ? l - from : 0) + to;
        LibVaultLedger.lienAdvanceOwed(owner, lendingAsset, loanId, from, to);
        _sync(s, owner, lendingAsset, collateralAsset, slot, 0);
    }

    // ─── Permissionless housekeeping ──────────────────────────────────────

    /// @notice Move the stored Available total for a lending asset forward
    ///         over up to `maxDays` passed days, taking out what left on each.
    ///         Anyone may call it.
    /// @dev    No figure depends on it: the view subtracts the days not yet
    ///         rolled itself, and every lender write rolls its asset first (at
    ///         most `LibMarketLedger.MAX_ROLL_DAYS` days). It exists so a write
    ///         after a long quiet gap stays cheap. Moves no funds.
    function rollMarketLedger(address lendingAsset, uint256 maxDays) external {
        LibMarketLedger.roll(LibVaipakam.storageSlot().availableByAsset[lendingAsset], maxDays);
    }

    // ─── Views ────────────────────────────────────────────────────────────

    /// @notice The common ledger for one lending asset, across every
    ///         collateral asset. Available is stated as of the start of today
    ///         (UTC): a slot with an end date leaves its lender's open room at
    ///         the end of its closing day, so a slot whose fill window closes
    ///         today still counts until the day ends.
    /// @return setAside The sum of every lender's lending balance in
    ///         `lendingAsset`: money set aside to lend, counted once.
    /// @return available What lenders can lend now: the sum, over lenders, of
    ///         the lesser of the lender's balance and the open room of its
    ///         active slots (each slot's unused exposure, counted when at least
    ///         its smallest fill), and zero for a lender whose balance is
    ///         below the smallest fill of every one of those slots. A balance
    ///         at or above that floor may still be below the smallest fill of
    ///         every slot that has room left; it is counted, so the figure may
    ///         exceed what can be filled by less than one smallest fill per
    ///         lender. A slot counts from the moment its terms are set; the
    ///         minimum age before a fill (`ConfigFacet.getMinTermsAgeSec`) is
    ///         left out. The borrow preview, which runs every fill check, is
    ///         the binding answer to what one borrow would get.
    /// @return lent The open principal of every ERC-20 loan in
    ///         `lendingAsset` that is `Active` or `FallbackPending`, from any
    ///         route.
    /// @return lentFromSlots The part of `lent` held from Auto-lend slots now:
    ///         exactly the sum of their live principal. "How full" is
    ///         `lentFromSlots / (lentFromSlots + available)`, on the same
    ///         start-of-day basis.
    /// @return lentInstant The part of `lent` opened through the instant
    ///         market (#3656), fixed when each loan opens.
    function getMarketLedger(address lendingAsset)
        external
        view
        returns (uint256 setAside, uint256 available, uint256 lent, uint256 lentFromSlots, uint256 lentInstant)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LentTotals storage t = s.lentByAsset[lendingAsset];
        return (
            s.setAsideByAsset[lendingAsset],
            LibMarketLedger.availableOf(s.availableByAsset[lendingAsset]),
            t.all,
            t.fromSlots,
            t.instant
        );
    }

    /// @notice The Lent figures for one (lending asset, collateral asset)
    ///         pair. See {getMarketLedger}. The ledger keeps no Available per
    ///         pair: one balance serves every pair its owner has a slot on, so
    ///         what is available to one pair is a figure for that pair only,
    ///         read per slot from {getSlotLedger}, and never summed across
    ///         pairs. `collateralAsset` zero reads the BASKET slots' row
    ///         (#4537): loans lent against a basket, never a pair with an
    ///         asset zero. The lending asset's totals ({getMarketLedger})
    ///         include it.
    function getPairLedger(address lendingAsset, address collateralAsset)
        external
        view
        returns (uint256 lent, uint256 lentFromSlots, uint256 lentInstant)
    {
        LibVaipakam.LentTotals storage t = LibVaipakam.storageSlot().lentByPair[lendingAsset][collateralAsset];
        return (t.all, t.fromSlots, t.instant);
    }

    /// @notice One slot's share of the ledger now, on the same basis as
    ///         {getMarketLedger}.
    /// @return room      Its unused exposure while active and inside its fill
    ///         window, zero below its smallest fill: its part of its owner's
    ///         open room. At most 2^128 - 1: a slot with no exposure limit
    ///         (or more unused exposure than that) reads as 2^128 - 1, the
    ///         same cap a lending balance gets, so the lender's figures and
    ///         their sums stay exact.
    /// @return couldFill What it could lend now: the lesser of `room` and its
    ///         owner's lending balance, zero below its smallest fill. The
    ///         owner's other slots draw on the same balance, and the first
    ///         fill is served.
    /// @return live      The outstanding principal of the loans it holds.
    function getSlotLedger(address owner, address lendingAsset, address collateralAsset, uint8 slot)
        external
        view
        returns (uint256 room, uint256 couldFill, uint256 live)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LenderIntent storage intent = LibVaipakam.intentAt(s, owner, lendingAsset, collateralAsset, slot);
        live = s.lenderIntentLivePrincipal[owner][lendingAsset][collateralAsset][slot];
        (room,) = LibMarketLedger.slotRoom(intent, live);
        couldFill = LibMarketLedger.slotCouldFill(intent, live, s.lendingBalance[owner][lendingAsset]);
    }

    /// @notice One lender's share of the ledger in one asset now, on the same
    ///         basis as {getMarketLedger}.
    /// @return balance   Its lending balance.
    /// @return openRoom  The open room of its active slots on the asset.
    /// @return floor     The smallest fill among those slots (0 = none
    ///         active); a balance below it counts for nothing.
    /// @return available Its share of Available: the lesser of `balance` and
    ///         `openRoom`, zero below `floor`.
    function getLenderLedger(address owner, address lendingAsset)
        external
        view
        returns (uint256 balance, uint256 openRoom, uint256 floor, uint256 available)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LenderLedgerRecord storage r = s.lenderLedger[owner][lendingAsset];
        balance = s.lendingBalance[owner][lendingAsset];
        openRoom = LibMarketLedger.openRoomOf(r);
        floor = r.floor;
        available = LibMarketLedger.contribution(balance, openRoom, floor);
    }

    /// @notice What one loan last added to Lent, whether an Auto-lend slot
    ///         holds it now, and whether the instant market opened it (fixed
    ///         when the loan opened). `instant` is the one answer to "is this
    ///         an instant-market loan"; a loan's borrowing says nothing about
    ///         that (any loan may join one).
    function getLoanLentRecord(uint256 loanId) external view returns (LibVaipakam.LentRecord memory) {
        return LibVaipakam.storageSlot().loanLentRecord[loanId];
    }

    // ─── Internals ────────────────────────────────────────────────────────

    function _onlyDiamond() private view {
        if (msg.sender != address(this)) revert OnlyDiamondInternal();
    }

    function _origin(LibVaipakam.Storage storage s, uint256 loanId)
        private
        view
        returns (LibVaipakam.IntentOrigin storage io)
    {
        io = s.intentOrigin[loanId];
        if (io.owner == address(0)) revert SlotOriginMissing(loanId);
    }

    /// @dev The one place every slot figure passes through: reconciles the
    ///      slot's room, then its owner's share of Available, and states the
    ///      slot's stored live principal in {SlotLedgerSet}. `loanId` is the
    ///      loan that moved, or 0.
    function _sync(
        LibVaipakam.Storage storage s,
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 loanId
    ) private {
        uint256 live = s.lenderIntentLivePrincipal[owner][lendingAsset][collateralAsset][slot];
        LibMarketLedger.syncSlotRoom(
            s,
            owner,
            lendingAsset,
            LibVaipakam.intentKeyHash(owner, lendingAsset, collateralAsset, slot),
            LibVaipakam.intentAt(s, owner, lendingAsset, collateralAsset, slot),
            live
        );
        _syncLender(s, owner, lendingAsset);
        emit SlotLedgerSet(owner, lendingAsset, collateralAsset, slot, loanId, live);
    }

    /// @dev Reconciles one lender's share of Available and states its
    ///      balance and open room in {LendingBalanceSet}.
    function _syncLender(LibVaipakam.Storage storage s, address owner, address lendingAsset) private {
        (uint256 balance, uint256 openRoom) = LibMarketLedger.syncLender(s, owner, lendingAsset);
        emit LendingBalanceSet(owner, lendingAsset, balance, openRoom);
    }
}
