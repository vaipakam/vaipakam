// src/libraries/LibRateAuction.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibRiskAccess} from "./LibRiskAccess.sol";

/**
 * @title  LibRateAuction
 * @author Vaipakam Developer Team
 * @notice #4132 — the rate auction's shared rules: the ladder, the times, the
 *         states and the settings with their defaults. Inlined in the two
 *         auction facets (`RateAuctionFacet`, `RateAuctionSettleFacet`) so
 *         both read one rule. Design: `docs/DesignsAndPlans/RateAuctionDesign.md`.
 * @dev    The ladder (AUC-014, design 4.2 and 13 item 2): the top step is
 *         exactly the borrower's highest rate, the steps run down in equal
 *         sizes of a whole number of basis points, the size is the smallest
 *         that keeps the ladder to 256 steps or fewer, and no step is at zero.
 *         A step is named by its index from the top (0 = the highest rate),
 *         so a LOWER rate is a HIGHER index.
 *
 *         Times (state model 1.1): the closing time moves only for a late bid
 *         and never past the first closing time plus one hour; the end time
 *         is the closing time plus the settle window recorded at the open;
 *         the latest possible end time is the first closing time plus one
 *         hour plus that window.
 */
library LibRateAuction {
    // ─── States ───────────────────────────────────────────────────────────

    /// @notice Open: bids may be placed until the closing time.
    uint8 internal constant STATUS_OPEN = 1;
    /// @notice Cancelled by the borrower before any bid (final).
    uint8 internal constant STATUS_CANCELLED = 2;
    /// @notice Closed with the total bid below the least amount (final).
    uint8 internal constant STATUS_LAPSED = 3;
    /// @notice Closed: the rate, the amount to fill and the clearing share
    ///         are recorded.
    uint8 internal constant STATUS_CLOSED = 4;

    /// @notice The bid's money rests under its lien.
    uint8 internal constant BID_STANDING = 1;
    /// @notice The bid's lien is gone without a loan: released.
    uint8 internal constant BID_RELEASED = 2;
    /// @notice The bid's fill became a loan; any remainder was released.
    uint8 internal constant BID_LOAN_OPENED = 3;
    /// @notice The bid had its turn in the settle and its loan did not open
    ///         for a reason of its own (AUC-063); its money may be released at once.
    uint8 internal constant BID_SKIPPED = 4;

    /// @notice What a release of a bid states as its reason.
    uint8 internal constant RELEASE_LAPSED = 1;
    uint8 internal constant RELEASE_ABOVE_CLEARING = 2;
    uint8 internal constant RELEASE_ENDED = 3;
    uint8 internal constant RELEASE_REMAINDER = 4;
    uint8 internal constant RELEASE_CANCELLED = 5;
    /// @notice A bid on the clearing step that the close filled nothing:
    ///         behind the bids that used what was left, or the one whose
    ///         share was below the smallest loan (AUC-053, AUC-054).
    uint8 internal constant RELEASE_NOT_FILLED = 6;
    /// @notice The settle is over for it: a bid it skipped, or the collateral no
    ///         loan took once every filled bid has had its turn.
    uint8 internal constant RELEASE_NOT_LENT = 7;

    // ─── Fixed bounds of the design ───────────────────────────────────────

    /// @notice The most steps a ladder has.
    uint256 internal constant MAX_STEPS = 256;
    /// @notice The most bids one wallet places in one auction (AUC-034).
    uint8 internal constant MAX_BIDS_PER_WALLET = 8;
    /// @notice The most filled bids one settle call takes, a governed setting
    ///         inside this range; 0 stored means the default. The ceiling is
    ///         the most loans one auction can open (half the borrowing cap's
    ///         ceiling of 16), and the default keeps a call within the
    ///         per-transaction gas cap at the measured cost of each loan.
    /// @dev What one bid's turn in a settle call came to (AUC-063a): its
    ///      loan opened; skipped, because the refusal was the bid's own (its
    ///      money, its bidder flagged, its Terms or risk standing, its own
    ///      limits) and its turn is spent; or not opened now, for any other
    ///      reason (the pair's price or risk level, the borrower, a pause,
    ///      anything not known to be the bid's own): nothing changed, and a
    ///      later call may name the bid again until the end time.
    uint8 internal constant SETTLE_OPENED = 1;
    uint8 internal constant SETTLE_SKIPPED = 2;
    uint8 internal constant SETTLE_NOT_OPENED = 3;
    /// @dev Bounded at 2 until a settled loan costs less (#3851, #4184,
    ///      re-measured on #4199): 2 loans take about 10.7M gas, 3 about
    ///      14.9M.
    uint8 internal constant MIN_SETTLE_BATCH = 1;
    uint8 internal constant MAX_SETTLE_BATCH = 2;
    uint8 internal constant DEFAULT_SETTLE_BATCH = 2;
    /// @notice A bid or improvement this close to the closing time moves it
    ///         (AUC-039).
    uint64 internal constant LATE_WINDOW = 10 minutes;
    /// @notice How far a late bid may move the closing time past the first
    ///         closing time (AUC-039, AUC-072).
    uint64 internal constant MAX_EXTENSION = 1 hours;
    /// @notice The nearest closing time an open may state (AUC-010).
    uint64 internal constant MIN_CLOSE_SECS = 1 hours;

    // ─── Settings: defaults and bounds (design 4.1, 4.5) ──────────────────

    uint32 internal constant DEFAULT_MIN_SIZE_WHOLE = 10_000;
    uint32 internal constant MIN_MIN_SIZE_WHOLE = 1_000;
    uint32 internal constant MAX_MIN_SIZE_WHOLE = 1_000_000;

    uint16 internal constant DEFAULT_MIN_BID_BPS = 100;
    uint16 internal constant MIN_MIN_BID_BPS = 50;
    uint16 internal constant MAX_MIN_BID_BPS = 1_000;

    uint32 internal constant DEFAULT_MAX_CLOSE_SECS = 72 hours;
    uint32 internal constant MIN_MAX_CLOSE_SECS = 1 hours;
    uint32 internal constant MAX_MAX_CLOSE_SECS = 7 days;

    uint32 internal constant DEFAULT_SETTLE_WINDOW_SECS = 6 hours;
    uint32 internal constant MIN_SETTLE_WINDOW_SECS = 1 hours;
    uint32 internal constant MAX_SETTLE_WINDOW_SECS = 48 hours;

    uint16 internal constant DEFAULT_CUSHION_BPS = 1_000;
    uint16 internal constant MAX_CUSHION_BPS = 2_500;

    uint8 internal constant DEFAULT_MAX_OPEN_PER_WALLET = 2;
    uint8 internal constant MIN_MAX_OPEN_PER_WALLET = 1;
    uint8 internal constant MAX_MAX_OPEN_PER_WALLET = 8;

    /// @notice The settings in force, each zero field read as its default.
    ///         Fixed-at-open values (the settle window) are read once, at the
    ///         open, and recorded on the auction.
    struct Settings {
        bool enabled;
        uint8 maxOpenPerWallet;
        uint16 minBidBps;
        uint16 cushionBps;
        uint32 minSizeWhole;
        uint32 maxCloseSecs;
        uint32 settleWindowSecs;
    }

    function settings() internal view returns (Settings memory c) {
        LibVaipakam.RateAuctionConfig storage r = LibVaipakam.storageSlot().rateAuctionCfg;
        c.enabled = r.enabled;
        c.maxOpenPerWallet = r.maxOpenPerWallet == 0 ? DEFAULT_MAX_OPEN_PER_WALLET : r.maxOpenPerWallet;
        c.minBidBps = r.minBidBps == 0 ? DEFAULT_MIN_BID_BPS : r.minBidBps;
        // The cushion may be set to zero, so its default is keyed on a flag.
        c.cushionBps = r.cushionSet ? r.cushionBps : DEFAULT_CUSHION_BPS;
        c.minSizeWhole = r.minSizeWhole == 0 ? DEFAULT_MIN_SIZE_WHOLE : r.minSizeWhole;
        c.maxCloseSecs = r.maxCloseSecs == 0 ? DEFAULT_MAX_CLOSE_SECS : r.maxCloseSecs;
        c.settleWindowSecs = r.settleWindowSecs == 0 ? DEFAULT_SETTLE_WINDOW_SECS : r.settleWindowSecs;
    }

    // ─── The ladder ───────────────────────────────────────────────────────

    /// @notice The ladder for a highest rate: the step size in basis points
    ///         and the number of steps. `maxRateBps` must be at least 1.
    function ladder(uint256 maxRateBps) internal pure returns (uint16 stepBps, uint16 stepCount) {
        uint256 size = (maxRateBps - 1) / MAX_STEPS + 1;
        stepBps = uint16(size);
        stepCount = uint16((maxRateBps - 1) / size + 1);
    }

    /// @notice The rate of step `step` (0 = the top).
    function rateOf(LibVaipakam.RateAuction storage a, uint256 step) internal view returns (uint256) {
        return a.maxRateBps - step * a.stepBps;
    }

    /// @notice The step a rate names, and whether it is on the ladder: at or
    ///         below the top, above zero, and a whole number of steps down.
    function stepOf(LibVaipakam.RateAuction storage a, uint256 rateBps)
        internal
        view
        returns (bool onLadder, uint16 step)
    {
        uint256 top = a.maxRateBps;
        if (rateBps == 0 || rateBps > top) return (false, 0);
        uint256 down = top - rateBps;
        if (down % a.stepBps != 0) return (false, 0);
        return (true, uint16(down / a.stepBps));
    }

    // ─── Times ────────────────────────────────────────────────────────────

    /// @notice The end time: the closing time plus the recorded settle window.
    function endAt(LibVaipakam.RateAuction storage a) internal view returns (uint256) {
        return uint256(a.closeAt) + a.settleWindowSecs;
    }

    /// @notice The latest the end time can ever be (AUC-072).
    function latestEndAt(LibVaipakam.RateAuction storage a) internal view returns (uint256) {
        return uint256(a.firstCloseAt) + MAX_EXTENSION + a.settleWindowSecs;
    }

    /// @notice Whether the end time has passed (or is now): from then settle
    ///         is refused and everything not lent can be released (AUC-070).
    function ended(LibVaipakam.RateAuction storage a) internal view returns (bool) {
        return block.timestamp >= endAt(a);
    }

    /// @notice Whether every bid the close filled has had its turn: its loan
    ///         opened or it was skipped. Meaningful once closed, when at least
    ///         one bid is filled.
    function settled(LibVaipakam.RateAuction storage a) internal view returns (bool) {
        return uint256(a.loansOpened) + a.bidsSkipped == a.loansToFill;
    }

    /// @notice The closing time a bid or improvement placed now leaves: moved
    ///         to ten minutes from now when inside the last ten minutes, never
    ///         past one hour after the first closing time (AUC-039).
    function closeAfterBid(LibVaipakam.RateAuction storage a) internal view returns (uint64) {
        uint64 close = a.closeAt;
        uint64 nowTs = uint64(block.timestamp);
        if (nowTs + LATE_WINDOW <= close) return close;
        uint64 moved = nowTs + LATE_WINDOW;
        uint64 cap = a.firstCloseAt + MAX_EXTENSION;
        return moved > cap ? cap : moved;
    }

    // ─── A step's joining order (AUC-053a) ────────────────────────────────

    /// @notice Put `bidId` at the back of its step's list.
    function joinStep(LibVaipakam.Storage storage s, uint256 auctionId, uint16 step, uint256 bidId) internal {
        LibVaipakam.RateAuctionStepQueue storage q = s.rateAuctionStepQueue[auctionId][step];
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        uint64 id = uint64(bidId);
        uint64 tail = q.tail;
        b.prevInStep = tail;
        b.nextInStep = 0;
        if (tail == 0) q.head = id;
        else s.auctionBids[tail].nextInStep = id;
        q.tail = id;
        ++q.count;
    }

    /// @notice Take `bidId` out of its step's list, wherever it stands.
    function leaveStep(LibVaipakam.Storage storage s, uint256 auctionId, uint16 step, uint256 bidId) internal {
        LibVaipakam.RateAuctionStepQueue storage q = s.rateAuctionStepQueue[auctionId][step];
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        uint64 prev = b.prevInStep;
        uint64 next = b.nextInStep;
        if (prev == 0) q.head = next;
        else s.auctionBids[prev].nextInStep = next;
        if (next == 0) q.tail = prev;
        else s.auctionBids[next].prevInStep = prev;
        b.prevInStep = 0;
        b.nextInStep = 0;
        --q.count;
    }

    // ─── Open count ───────────────────────────────────────────────────────

    /// @notice Take the auction off its borrower's open count, once: at the
    ///         cancel, the close, or the first step after the end time.
    function uncount(LibVaipakam.Storage storage s, LibVaipakam.RateAuction storage a) internal {
        if (!a.countedOpen) return;
        a.countedOpen = false;
        uint8 n = s.openRateAuctionsOf[a.borrower];
        if (n != 0) s.openRateAuctionsOf[a.borrower] = n - 1;
    }

    // ─── Risk standing ────────────────────────────────────────────────────

    /// @notice The recorded risk-access standing packs the effective tier in
    ///         the low bits and, in the top bit, that the party's strict mode
    ///         did not block the pair when it committed (design 13 item 4).
    uint8 internal constant STANDING_PAIR_CLEAR = 0x80;

    function packStanding(uint8 tier, bool pairClear) internal pure returns (uint8) {
        return pairClear ? tier | STANDING_PAIR_CLEAR : tier;
    }

    // ─── The settle's binding (AUC-064, AUC-065) ──────────────────────────

    /// @dev Transient: the auction and bid whose loan is opening in this
    ///      call. Set only by the settle around its one match and cleared
    ///      after it, so the opening rule's host and the match's risk gate
    ///      can read each party's commitment instead of its live standing.
    bytes32 private constant SETTLE_AUCTION = keccak256("vaipakam.rateAuction.settle.auction");
    bytes32 private constant SETTLE_BID = keccak256("vaipakam.rateAuction.settle.bid");

    function bindSettle(uint256 auctionId, uint256 bidId) internal {
        bytes32 ka = SETTLE_AUCTION;
        bytes32 kb = SETTLE_BID;
        assembly ("memory-safe") {
            tstore(ka, auctionId)
            tstore(kb, bidId)
        }
    }

    function clearSettle() internal {
        bindSettle(0, 0);
    }

    /// @notice Whether an auction's loan is opening in this call. Its size was
    ///         admitted at the open, against the smallest loan of that moment,
    ///         so the offer value floor is not asked of it again (AUC-054).
    function settling() internal view returns (bool bound) {
        bytes32 ka = SETTLE_AUCTION;
        assembly ("memory-safe") {
            bound := iszero(iszero(tload(ka)))
        }
    }

    /// @notice Whether `wallet` is a party of the auction loan opening now,
    ///         and if so its risk-access standing recorded when it committed:
    ///         the borrower's at the open, the bidder's at the bid.
    function committedParty(LibVaipakam.Storage storage s, address wallet)
        internal
        view
        returns (bool committed, uint8 standing)
    {
        bytes32 ka = SETTLE_AUCTION;
        bytes32 kb = SETTLE_BID;
        uint256 auctionId;
        uint256 bidId;
        assembly ("memory-safe") {
            auctionId := tload(ka)
            bidId := tload(kb)
        }
        if (auctionId == 0 || wallet == address(0)) return (false, 0);
        LibVaipakam.RateAuction storage a = s.rateAuctions[auctionId];
        if (wallet == a.borrower) return (true, a.riskStanding);
        LibVaipakam.AuctionBid storage b = s.auctionBids[bidId];
        if (wallet == b.bidder) return (true, b.riskStanding);
        return (false, 0);
    }

    /// @notice The pair's risk requirement as it stands now, tested against a
    ///         standing recorded at commitment (AUC-065). A lower tier, strict
    ///         mode or a withdrawn consent afterwards changes nothing; a pair
    ///         that itself became riskier refuses as the live gate would.
    function requireCommittedStanding(address actor, uint8 standing, LibRiskAccess.PairId memory p)
        internal
        view
    {
        LibVaipakam.RiskAccessLevel required = LibRiskAccess._pairRequiredLevel(p);
        uint8 tier = standing & ~STANDING_PAIR_CLEAR;
        if (tier < uint8(required)) revert LibRiskAccess.RiskTierTooLow(actor, uint8(required), tier);
        // No auction pair carried an illiquid consent: version one is liquid
        // and priced on both legs (AUC-007).
        if (required == LibVaipakam.RiskAccessLevel.IlliquidCustom) {
            revert LibRiskAccess.IlliquidPairNotConsented(actor, LibRiskAccess.pairKey(p));
        }
        if (required == LibVaipakam.RiskAccessLevel.BroadLiquid && standing & STANDING_PAIR_CLEAR == 0) {
            revert LibRiskAccess.MidTierPairNotAcknowledged(actor, LibRiskAccess.pairKey(p));
        }
    }
}
