// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibVaultLienTypes
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 part 2 — the one source of a vault's lien rows
 *         (VaultOutflowPolicyDesign §3.7.2 item 3): the classes, the row, the
 *         key and the ceiling rule. The vault code (`VaultLedger`) and the
 *         Diamond (`LibVaultLedger`) both read it.
 *
 *         A lien is one position side this vault backs, keyed by its class
 *         and its `ref`. Its row records the asset, token id and amount, this
 *         side's position token and the other side's, and the commitment it
 *         opened under. A collateral lien also records, from the terms its
 *         owner signed, what the vault needs to bound the loan's debt at any
 *         moment: the principal still owed, the highest rate, the late-fee
 *         cap and the fees the terms allow, the time it opened, the signed
 *         term and whether that term carries a full-term interest minimum,
 *         and the earliest time the collateral may be taken for a missed due
 *         date.
 *
 *         The ceiling at a moment is computed then (ruled 2026-11-20), never
 *         fixed at signing: the principal still owed, plus the interest bound
 *         stamped when that principal last changed, plus interest at the
 *         highest rate over the real time since that stamp (over the whole
 *         signed term at least, for a loan with a full-term minimum), plus the
 *         late-fee cap fixed at opening, plus the fees allowed. It
 *         reads only block time, so a pause, a sequencer outage or a late
 *         default needs no special case.
 * @dev    Pure. Class numbers are never reused for another meaning.
 */
library LibVaultLienTypes {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant YEAR = 365 days;

    /// @notice No lien: an unset row.
    uint8 internal constant NONE = 0;
    /// @notice A lender offer's principal (`ref` = the offer id).
    uint8 internal constant OFFER_PRINCIPAL = 1;
    /// @notice What an open offer holds for its position token: a borrower
    ///         offer's collateral, a sale or a refinance request's leg
    ///         (`ref` = the offer's position token).
    uint8 internal constant OFFER_HOLD = 2;
    /// @notice A loan's collateral (`ref` = the loan id).
    uint8 internal constant COLLATERAL = 3;
    /// @notice The lending mandate: the amount set aside to lend in one
    ///         lending asset (`ref` = the asset as a number).
    uint8 internal constant LENDING_MANDATE = 4;
    /// @notice A borrowing's reserve (`ref` = borrowing id << 8 | kind).
    uint8 internal constant RESERVE = 5;
    /// @notice A rate auction's collateral, held in the borrower's vault until
    ///         it becomes the loans' or is released (`ref` = the auction id).
    uint8 internal constant AUCTION_COLLATERAL = 6;
    /// @notice A rate auction bid's money, held in the bidder's vault until it
    ///         is lent or released (`ref` = the bid id).
    uint8 internal constant AUCTION_BID = 7;
    /// @notice The highest class this record keeps.
    uint8 internal constant LAST_CLASS = AUCTION_BID;

    struct Lien {
        uint8 class_;
        address asset;
        uint256 tokenId;
        uint256 amount;
        /// @notice This side's position token (0 where the side has none yet).
        uint256 ownToken;
        /// @notice The other side's position token (0 until known).
        uint256 otherToken;
        /// @notice The commitment the lien opened under (0 before part 2c
        ///         binds every opening to one).
        bytes32 commitment;
        // ── a collateral lien's signed terms (zero for other classes) ──
        uint256 principalOwed;
        /// @notice Interest bounded up to `stampedAt`.
        uint256 interestBound;
        uint256 feesAllowed;
        /// @notice The late-fee cap as an amount, fixed when the lien opens
        ///         (the cap's share of the principal lent).
        uint256 lateFeeCap;
        uint64 openedAt;
        uint64 stampedAt;
        uint64 earliestTake;
        uint32 termSecs;
        uint32 highestRateBps;
        uint16 ltvBps;
        bool fullTermMin;
        /// @notice Where a collateral lien's terms came from (#3379 B3 part
        ///         2c-3c): `TERMS_NONE` not yet recorded, `TERMS_SIGNED` the
        ///         owner's accepted commitment (the Diamond's later statement
        ///         of the loan must agree with it), `TERMS_STATED` the
        ///         Diamond's statement alone (a row opened without an owner
        ///         commitment, until a later #3379 B3 step binds every opening).
        uint8 termsFrom;
    }

    /// @notice `Lien.termsFrom`: no terms recorded.
    uint8 internal constant TERMS_NONE = 0;
    /// @notice `Lien.termsFrom`: from the owner's signed commitment.
    uint8 internal constant TERMS_SIGNED = 1;
    /// @notice `Lien.termsFrom`: stated by the Diamond, no commitment behind them.
    uint8 internal constant TERMS_STATED = 2;
    /// @notice The highest late fee any loan may carry, as a share of the
    ///         principal (`LibVaipakam.LATE_FEE_CAP_BPS`): the vault bounds
    ///         the late-fee cap a Diamond states for a signed row by it.
    uint256 internal constant LATE_FEE_CAP_BPS = 500;

    /// @notice What a balance the owner keeps stands under, apart from its
    ///         row (which is deleted when drawn to zero while its loans are
    ///         out): the latest owner commitment that widened it and, for a
    ///         lending balance, the renewal terms that commitment signed. The
    ///         terms are recorded here; no renewal (a keeper re-setting-aside
    ///         what a loan this balance funded returned) is checked against
    ///         them yet (#4900). What they state: `renewCeiling` caps the
    ///         set-aside amount plus what its loans still owe (0 = no
    ///         renewal), `renewInterest` lets returned interest be renewed as
    ///         well as principal, and none runs after `renewUntil`. The
    ///         vault stamps its own lock count and replacement epoch when the
    ///         owner signs: a lock, a later lock or a replacement of the
    ///         account since then ends every renewal (`lockCount`, `epoch`).
    struct Standing {
        bytes32 commitment;
        uint256 renewCeiling;
        bool renewInterest;
        uint64 renewUntil;
        uint64 lockCount;
        uint64 epoch;
    }

    /// @notice #3379 B3 part 2c-3b — a loan the lending balance row `key`
    ///         funded, as this vault recorded it: `drew` is what left the row
    ///         for the loan in the transaction that opened or took it (never
    ///         more than the row actually gave up then), `renewed` how much of
    ///         that principal a renewal has already set aside again or a
    ///         claim has paid out, and `face` the loan's outstanding principal
    ///         when the record opened. `drew` may be less than `face` (a loan
    ///         bought below par): each unit of `face` the loan repays returns
    ///         `drew / face` of what the row gave up. `advanced` is the
    ///         part of `drew` the holder already received as an advance
    ///         against the position (#3760) and has not repaid themselves:
    ///         the loan repays that principal to the advance, not to them.
    ///         `back` is the principal of the loan measured as arrived for the
    ///         lender side since the record opened, in units of `face` and at
    ///         most `face`. It is written where the money is booked as
    ///         arrived, never worked out from the debt, so a payment that
    ///         lowered the debt but has not reached the lender side (one the
    ///         token refused, parked with its payer) does not count.
    ///         `position` is the lender position token the funding bought. A
    ///         sale or a takeover mints a new one, so it is what makes one
    ///         funding of a loan distinct from another: only an arrival for
    ///         that position counts here, and only that position's record is
    ///         kept through a move between slots.
    struct Funded {
        bytes32 key;
        uint256 drew;
        uint256 renewed;
        uint256 face;
        uint256 advanced;
        uint256 back;
        uint256 position;
    }

    /// @notice #3379 B3 part 2c-3b — an advance the lending balance row `key`
    ///         funded against another lender's position: `owed` is its
    ///         principal still out, at most what the row gave up for it.
    struct AdvanceOwed {
        bytes32 key;
        uint256 owed;
    }

    /// @notice #4534 — the owner's refill rule on a borrowing's collateral
    ///         reserve row (a `ReserveRefill` commitment): the asset, the
    ///         health factors the Diamond refills at and towards, the free
    ///         balance the owner keeps, the most per refill and per window
    ///         (the window counted per asset across every row of this vault),
    ///         and the end date. The vault stamps what it ends with: the
    ///         owner wallet, the applied signers and its count of payments to
    ///         the recovery address (an escape or a clawback) when the owner
    ///         signed. `ended` = withdrawn by the owner or ended by the
    ///         Diamond.
    struct Refill {
        bytes32 commitment;
        address asset;
        uint64 endsAt;
        bool ended;
        uint256 triggerHf;
        uint256 targetHf;
        uint256 floor;
        uint256 maxPerRefill;
        uint256 maxPerWindow;
        address owner;
        bytes32 signers;
        uint64 recoveryOuts;
    }

    /// @notice #4534 — one hour of an asset's refill window: the hour it
    ///         counts (`block.timestamp / 1 hours`) and the amount refilled in
    ///         it across every row.
    struct RefillHour {
        uint64 hour;
        uint256 amount;
    }

    /// @notice #4534 — the hourly slots an asset's refill window keeps: one
    ///         more than the window's hours, so a refill counts for at least
    ///         the full window (PRM-131) and never less.
    uint256 internal constant REFILL_SLOTS = 25;
    /// @notice PRM-131 — the refill window, fixed in the platform's code.
    uint256 internal constant REFILL_WINDOW = 24 hours;
    /// @notice PRM-132 — the least time between two refills of one row, and
    ///         after an unlock, fixed in the platform's code.
    uint256 internal constant REFILL_SPACING = 1 hours;
    /// @notice The reserve kind a refill rule names: a borrowing's collateral
    ///         reserve (kind 1; kind 0 is its payment reserve).
    uint8 internal constant REFILL_RESERVE_KIND = 1;

    /// @notice What a refill of a borrowing's collateral reserve may set aside
    ///         now, by the vault's own figures (`VaultLedger.refillRoomOf`). The health
    ///         factors are the platform's to price, so `room` ignores them.
    struct RefillRoom {
        Refill rule;
        /// @notice The most a refill may set aside now (0 when `reason` != 0).
        uint256 room;
        /// @notice The first reason no refill can run now (`RefillRefused`'s
        ///         codes; 0 = none).
        uint8 reason;
        /// @notice When a time-bound reason (6, 7) lifts; 0 otherwise.
        uint256 nextAt;
        /// @notice What the rule's window most still allows for the asset.
        uint256 windowLeft;
        /// @notice The owner's free balance of the asset above the floor.
        uint256 aboveFloor;
        /// @notice The reserve row's amount now.
        uint256 rowAmount;
        /// @notice PRM-131 and PRM-132, fixed in this code.
        uint256 window;
        uint256 spacing;
    }

    /// @notice The loan terms an owner's commitment signs for the collateral
    ///         lien it backs (#3379 B3 part 2c-3c): the most principal the
    ///         loan may lend against it, the highest rate, the term and
    ///         whether interest is owed for the whole term at least. Zero for
    ///         a commitment that backs no collateral.
    struct Obligation {
        uint256 principal;
        uint32 rateBps;
        uint32 termSecs;
        bool fullTermMin;
    }

    /// @notice #4537 part B — one asset of a basket's lien: a lien that
    ///         names two or three ERC-20 assets, each with its own amount and
    ///         its own loan-to-value limit (0 on an offer's lien, which no
    ///         loan backs yet). The row of such a lien records no asset of its
    ///         own (`Lien.asset` zero, `Lien.amount` zero; a borrower offer's under
    ///         `OFFER_PRINCIPAL`, a loan's under `COLLATERAL`): its legs carry the
    ///         amounts, each in that asset's `liened` figure. The assets are
    ///         fixed when the lien opens; an amount may rise or fall, and a
    ///         leg at zero stays named until every leg is zero, when the lien
    ///         ends.
    struct Leg {
        address asset;
        uint256 amount;
        uint16 ltvBps;
    }

    /// @notice The fewest and the most assets a basket's lien names.
    uint256 internal constant BASKET_MIN_LEGS = 2;
    uint256 internal constant BASKET_MAX_LEGS = 3;

    /// @notice The key of the lien of `class_` for `ref`.
    function key(uint8 class_, uint256 ref) internal pure returns (bytes32) {
        return keccak256(abi.encode(class_, ref));
    }

    /// @notice The `ref` of what an open offer holds for its position token
    ///         in one asset and id.
    function holdRef(uint256 positionToken, address asset, uint256 tokenId) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(positionToken, asset, tokenId)));
    }

    /// @notice The `ref` of a borrowing's reserve of `kind`.
    function reserveRef(uint256 borrowingId, uint8 kind) internal pure returns (uint256) {
        return (borrowingId << 8) | kind;
    }

    /// @notice Interest at `rateBps` on `principal` over `secs`, rounded up:
    ///         the ceiling is an outer bound, so it never rounds below.
    function interest(uint256 principal, uint256 rateBps, uint256 secs) internal pure returns (uint256) {
        uint256 num = principal * rateBps * secs;
        uint256 den = BPS * YEAR;
        return num == 0 ? 0 : (num - 1) / den + 1;
    }

    /// @notice The interest of the current segment, since the last stamp.
    function segmentInterest(Lien memory l, uint256 nowTs) internal pure returns (uint256) {
        uint256 secs = nowTs > l.stampedAt ? nowTs - l.stampedAt : 0;
        if (l.fullTermMin && secs < l.termSecs) secs = l.termSecs;
        return interest(l.principalOwed, l.highestRateBps, secs);
    }

    /// @notice Stamp a change of the principal still owed: the interest of
    ///         the closing segment joins the bound, and a new segment starts.
    function restamp(Lien memory l, uint256 newPrincipalOwed, uint256 nowTs) internal pure {
        l.interestBound += segmentInterest(l, nowTs);
        l.principalOwed = newPrincipalOwed;
        l.stampedAt = uint64(nowTs);
    }

    /// @notice The most the loan this collateral lien backs can owe at
    ///         `nowTs`. Zero for a lien of any other class.
    function ceiling(Lien memory l, uint256 nowTs) internal pure returns (uint256) {
        if (l.class_ != COLLATERAL) return 0;
        return l.principalOwed + l.interestBound + segmentInterest(l, nowTs) + l.lateFeeCap + l.feesAllowed;
    }
}
