// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibPausable} from "./LibPausable.sol";
import {TestnetChains} from "../compliance/TestnetChains.sol";

/**
 * @title  LibFeeLevels
 * @author Vaipakam Developer Team
 * @notice The one place a fee setting, or a reduction of one, is written and
 *         read (owner decision 2026-12-24, PLT-130). Every setter writes
 *         through {write} and every reader reads through {inForce} or one of
 *         the named reads below it, so three rules hold for every fee at once:
 *
 *         - **A change after which somebody would pay more is a rise, and it
 *           waits.** It is recorded with its date, {riseWait} from the moment
 *           it is written, whoever decided it and by whatever route. Until the
 *           date the old figure applies; from the date the new one applies by
 *           itself, because every read compares the time. Nobody runs a step
 *           and nobody can bring the date forward.
 *         - **Any other change applies at once.**
 *         - **One change waits per fee.** A new change replaces it, and a rise
 *           then waits in full again. Writing the figure in force cancels it.
 *
 *         A write first takes over a waiting figure whose date has passed and
 *         compares after that, so it always compares with what applies. Both
 *         sides are resolved figures: a setting that was never made reads as
 *         its default, and the figure recorded as waiting is the one that will
 *         apply, so a later default in new code cannot change it.
 *
 *         Before the platform opens on a network for the first time
 *         ({LibPausable.everUnpaused}) nothing waits, so a deploy can set its
 *         fees. A later pause changes nothing here.
 *
 * @dev    A fee's figures are packed into one word (`Fee` below names the
 *         parts, in order). All fees but the discount table fit one storage
 *         slot with their waiting figure and its date; the table has a slot
 *         for each. New platform code can change these rules, under the delay
 *         of a code change.
 *
 *         Outside, on purpose: the Full tariff and the keeper's deposit fee
 *         (the payer signs the most they pay in that same step), the bounds of
 *         the flash fee (a consent keeps its own fee), the days over which a
 *         discount is averaged (a change helps some holders and costs others),
 *         the late fee (fixed in code), and the matcher's, integrator's and
 *         inviter's slices and the treasury's split with the reserve, which
 *         divide a fee and change nothing a party pays.
 */
library LibFeeLevels {
    /// @notice Every fee the rule covers. APPEND-ONLY: the number is the
    ///         storage key and the figure events carry.
    /// @dev    Parts, in the order {parts} returns them; "falls" marks a part
    ///         that is worse for the payer when it gets smaller.
    ///         - `OpeningFee`: first-period rate, first period in days
    ///           (falls), yearly rate, yearly limit.
    ///         - `InterestShare`: the platform's share of interest.
    ///         - `HandlingFee`: the platform's fee on a forced sale.
    ///         - `CallerReward`: the base the slippage is taken from, and the
    ///           most.
    ///         - `FallbackSplit`: the lender's extra, the treasury's part.
    ///         - `MatchFee`: the fee of each leg of an internal match.
    ///         - `NotificationFee`: VPFI for each loan side.
    ///         - `DiscountTable`: the four discounts (fall), the four VPFI
    ///           amounts they ask for.
    ///         - `InvitedReduction`: what an invited borrower pays less
    ///           (falls).
    ///         - `FlashPlatformShare`: the platform's part of a flash fee.
    ///         - `AssetRewardCap`: one asset's own limit on the caller's
    ///           reward; 0 means no limit, so it counts as the highest.
    enum Fee {
        OpeningFee,
        InterestShare,
        HandlingFee,
        CallerReward,
        FallbackSplit,
        MatchFee,
        NotificationFee,
        DiscountTable,
        InvitedReduction,
        FlashPlatformShare,
        AssetRewardCap
    }

    /// @notice How many members {Fee} has.
    uint256 internal constant FEE_COUNT = 11;

    // ── Ceilings, fixed in code (#4525, #4536) ──────────────────────────

    /// @notice The opening fee's first-period rate: 0.3%.
    uint16 internal constant MAX_FIRST_PERIOD_BPS = 30;
    /// @notice The opening fee's first period, in days.
    uint16 internal constant MIN_FIRST_PERIOD_DAYS = 7;
    uint16 internal constant MAX_FIRST_PERIOD_DAYS = 90;
    /// @notice The opening fee's yearly rate after the first period: 1.2%.
    uint16 internal constant MAX_YEARLY_BPS = 120;
    /// @notice The opening fee's yearly limit: 1.8% a year of the loan's term.
    uint16 internal constant MAX_YEARLY_LIMIT_BPS = 180;
    /// @notice The platform's share of interest: 15%.
    uint16 internal constant MAX_INTEREST_SHARE_BPS = 1_500;
    /// @notice The platform's handling fee on a forced sale: 3%.
    uint16 internal constant MAX_HANDLING_FEE_BPS = 300;
    /// @notice The caller's reward on a forced sale: the base 10%, the most 4%.
    uint16 internal constant MAX_REWARD_BASE_BPS = 1_000;
    uint16 internal constant MAX_REWARD_MOST_BPS = 400;
    /// @notice A close-out in kind: the lender's extra 5%, the treasury's part
    ///         3%, so together at most 8%.
    uint16 internal constant MAX_FALLBACK_LENDER_BPS = 500;
    uint16 internal constant MAX_FALLBACK_TREASURY_BPS = 300;
    /// @notice A tier's discount: 90%.
    uint16 internal constant MAX_DISCOUNT_BPS = 9_000;

    /// @notice The opening fee's yearly limit while never set: 1.2% (#4536).
    uint16 internal constant YEARLY_LIMIT_BPS_DEFAULT = 120;
    /// @notice The base of the caller's reward while never set: 6%.
    uint16 internal constant REWARD_BASE_BPS_DEFAULT = 600;

    /// @notice The unit a VPFI amount of the discount table is counted in, a
    ///         millionth of a VPFI: with 48 bits it reaches past the whole
    ///         supply, and the table fits one word.
    uint256 internal constant TABLE_UNIT = 1e12;

    /// @notice A fee figure changed at once. `asset` is zero but for
    ///         `AssetRewardCap`. The arrays hold the fee's parts in the order
    ///         {Fee} names them.
    /// @custom:event-category informational/config
    event FeeLevelChanged(Fee indexed fee, address indexed asset, uint256[] oldLevel, uint256[] newLevel);
    /// @notice A rise was announced: `newLevel` applies from `effectiveAt` and
    ///         `oldLevel` until then. Nothing is written on the date itself.
    /// @custom:event-category informational/config
    event FeeRiseAnnounced(
        Fee indexed fee, address indexed asset, uint256[] oldLevel, uint256[] newLevel, uint64 effectiveAt
    );
    /// @notice A rise that was still waiting is gone: another rise took its
    ///         place (`replaced`), or the fee was cut or put back.
    /// @custom:event-category informational/config
    event FeeRiseDropped(Fee indexed fee, address indexed asset, uint256[] dropped, uint64 wasDueAt, bool replaced);

    /// @dev A fee's stored state, in memory, whichever slots it lives in.
    struct State {
        uint256 level;
        uint256 waiting;
        uint64 effectiveAt;
        bool set;
    }

    // ── Reads ───────────────────────────────────────────────────────────

    /// @notice How long a rise waits here: 30 days, one hour on a test
    ///         network, nothing before the platform first opens. No setting.
    function riseWait() internal view returns (uint64) {
        if (!LibPausable.everUnpaused()) return 0;
        return TestnetChains.isTestnet(block.chainid) ? 1 hours : 30 days;
    }

    /// @notice The packed figure of `fee` that applies now.
    /// @dev    Not for `DiscountTable` ({table}) or `AssetRewardCap`
    ///         ({assetRewardCapBps}).
    function inForce(Fee fee) internal view returns (uint256) {
        LibVaipakam.FeeLevel storage f = LibVaipakam.storageSlot().feeLevels[uint256(fee)];
        return _applies(f, defaultOf(fee));
    }

    /// @dev One slot read: the waiting figure once its date has passed, else
    ///      the stored one, else `dflt`.
    function _applies(LibVaipakam.FeeLevel storage f, uint256 dflt) private view returns (uint256) {
        LibVaipakam.FeeLevel memory m = f;
        if (m.effectiveAt != 0 && block.timestamp >= m.effectiveAt) return m.waiting;
        return m.set ? m.level : dflt;
    }

    /// @notice The opening fee's four settings.
    function openingFee()
        internal
        view
        returns (uint256 firstPeriodBps, uint256 firstPeriodDays, uint256 yearlyBps, uint256 yearlyLimitBps)
    {
        uint256 w = inForce(Fee.OpeningFee);
        return (_part(w, 0), _part(w, 1), _part(w, 2), _part(w, 3));
    }

    /// @notice The platform's share of interest, in basis points.
    function interestShareBps() internal view returns (uint256) {
        return inForce(Fee.InterestShare);
    }

    /// @notice The platform's handling fee on a forced sale, in basis points.
    function handlingFeeBps() internal view returns (uint256) {
        return inForce(Fee.HandlingFee);
    }

    /// @notice The caller's reward: the base the realized slippage is taken
    ///         from, and the most, in basis points.
    function callerReward() internal view returns (uint256 baseBps, uint256 mostBps) {
        uint256 w = inForce(Fee.CallerReward);
        return (_part(w, 0), _part(w, 1));
    }

    /// @notice A close-out in kind: the lender's extra and the treasury's
    ///         part, in basis points of principal.
    function fallbackSplit() internal view returns (uint256 lenderBps, uint256 treasuryBps) {
        uint256 w = inForce(Fee.FallbackSplit);
        return (_part(w, 0), _part(w, 1));
    }

    /// @notice The fee of each leg of an internal match, in basis points.
    function matchFeeBps() internal view returns (uint256) {
        return inForce(Fee.MatchFee);
    }

    /// @notice The paid-notification fee, in VPFI wei for each loan side.
    function notificationFee() internal view returns (uint256) {
        return inForce(Fee.NotificationFee);
    }

    /// @notice What an invited borrower pays less, in basis points of the fee
    ///         after the hold discount.
    function invitedReductionBps() internal view returns (uint256) {
        return inForce(Fee.InvitedReduction);
    }

    /// @notice The platform's part of a flash fee: the setting, never more
    ///         than the share of interest in force.
    function flashPlatformShareBps() internal view returns (uint256) {
        uint256 set = inForce(Fee.FlashPlatformShare);
        uint256 share = interestShareBps();
        return set < share ? set : share;
    }

    /// @notice `asset`'s own limit on the caller's reward, in basis points;
    ///         0 means it has none.
    function assetRewardCapBps(address asset) internal view returns (uint256) {
        return _applies(LibVaipakam.storageSlot().assetRewardCap[asset], 0);
    }

    /// @notice The packed discount table that applies now.
    function table() internal view returns (uint256) {
        LibVaipakam.FeeTable storage t = LibVaipakam.storageSlot().discountTable;
        uint64 at = t.effectiveAt;
        if (at != 0 && block.timestamp >= at) return t.waiting;
        return t.set ? t.level : defaultOf(Fee.DiscountTable);
    }

    /// @notice The VPFI amounts the four tiers ask for: at least the first
    ///         three, more than the fourth.
    function tierThresholds() internal view returns (uint256 t1, uint256 t2, uint256 t3, uint256 t4Excl) {
        uint256 w = table();
        return (_threshold(w, 0), _threshold(w, 1), _threshold(w, 2), _threshold(w, 3));
    }

    /// @notice Tier `tier`'s discount in basis points; 0 for tier 0 and for a
    ///         tier that does not exist.
    function tierDiscountBps(uint8 tier) internal view returns (uint256) {
        if (tier == 0 || tier > 4) return 0;
        return _part(table(), tier - 1);
    }

    /// @notice The discount table's version that applies now: raised by one
    ///         when a waiting table takes over by itself, so the other
    ///         networks learn of it as of any other change.
    function tableVersion() internal view returns (uint16) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint64 at = s.discountTable.effectiveAt;
        uint16 stored = s.tierTableVersion;
        return at != 0 && block.timestamp >= at ? stored + 1 : stored;
    }

    /// @notice `fee`'s state as a reader needs it: the figure in force, and
    ///         the waiting one with its date (0 and 0 when nothing waits; a
    ///         date that has passed counts as taken over).
    function view_(Fee fee, address asset)
        internal
        view
        returns (uint256 level, uint256 waiting, uint64 effectiveAt, bool set)
    {
        State memory st = _load(fee, asset);
        _takeOver(st, fee);
        return (st.level, st.waiting, st.effectiveAt, st.set);
    }

    /// @notice Whether any of the platform's own fees has a rise waiting (the
    ///         launch check refuses to open while one does). An asset's own
    ///         reward limit is keyed by asset and is not walked here.
    function anyWaiting() internal view returns (bool) {
        for (uint256 i; i < FEE_COUNT; ++i) {
            if (Fee(i) == Fee.AssetRewardCap) continue;
            (,, uint64 at,) = view_(Fee(i), address(0));
            if (at != 0) return true;
        }
        return false;
    }

    // ── The write ───────────────────────────────────────────────────────

    /**
     * @notice Set `fee` to the packed figure `next`. The one writer.
     * @dev    The caller has checked the role and the ceilings. In order: take
     *         over a figure that is due; compare with what applies; then apply
     *         at once, or announce. A rise that was waiting is dropped either
     *         way.
     */
    function write(Fee fee, address asset, uint256 next) internal {
        State memory st = _load(fee, asset);
        bool tookOver = _takeOver(st, fee);
        uint256 old = st.level;
        uint64 wait = isRise(fee, old, next) ? riseWait() : 0;
        if (st.effectiveAt != 0) {
            emit FeeRiseDropped(fee, asset, parts(fee, st.waiting), st.effectiveAt, wait != 0);
        }
        bool first = !st.set;
        st.set = true;
        if (wait != 0) {
            st.waiting = next;
            st.effectiveAt = uint64(block.timestamp) + wait;
            emit FeeRiseAnnounced(fee, asset, parts(fee, old), parts(fee, next), st.effectiveAt);
        } else {
            st.level = next;
            st.waiting = 0;
            st.effectiveAt = 0;
            if (first || next != old) emit FeeLevelChanged(fee, asset, parts(fee, old), parts(fee, next));
        }
        _store(fee, asset, st);
        if (fee == Fee.DiscountTable) {
            // The takeover raises the stored version by the one {tableVersion}
            // already counted; a table that applies now raises it once more.
            uint16 bump = tookOver ? 1 : 0;
            if (wait == 0 && (first || next != old)) ++bump;
            if (bump != 0) LibVaipakam.storageSlot().tierTableVersion += bump;
        }
    }

    /// @notice Whether going from `old` to `next` makes any payer pay more:
    ///         any part worse, whatever the others do.
    function isRise(Fee fee, uint256 old, uint256 next) internal pure returns (bool) {
        if (old == next) return false;
        if (fee == Fee.AssetRewardCap) {
            // No limit counts as the highest.
            return next == 0 || (old != 0 && next > old);
        }
        uint256[] memory a = parts(fee, old);
        uint256[] memory b = parts(fee, next);
        for (uint256 i; i < a.length; ++i) {
            bool falls = fee == Fee.InvitedReduction || (fee == Fee.OpeningFee && i == 1)
                || (fee == Fee.DiscountTable && i < 4);
            if (falls ? b[i] < a[i] : b[i] > a[i]) return true;
        }
        return false;
    }

    // ── Packing ─────────────────────────────────────────────────────────

    /// @notice `word` as the parts of `fee`, in the order {Fee} names them; a
    ///         VPFI amount in wei.
    function parts(Fee fee, uint256 word) internal pure returns (uint256[] memory p) {
        if (fee == Fee.DiscountTable) {
            p = new uint256[](8);
            for (uint256 i; i < 4; ++i) {
                p[i] = _part(word, i);
                p[i + 4] = _threshold(word, i);
            }
            return p;
        }
        uint256 n = fee == Fee.OpeningFee ? 4 : (fee == Fee.CallerReward || fee == Fee.FallbackSplit) ? 2 : 1;
        p = new uint256[](n);
        if (n == 1) {
            p[0] = word;
            return p;
        }
        for (uint256 i; i < n; ++i) p[i] = _part(word, i);
    }

    /// @notice Two basis-point parts in one word.
    function pack2(uint256 a, uint256 b) internal pure returns (uint256) {
        return a | (b << 16);
    }

    /// @notice Four 16-bit parts in one word.
    function pack4(uint256 a, uint256 b, uint256 c, uint256 d) internal pure returns (uint256) {
        return a | (b << 16) | (c << 32) | (d << 48);
    }

    /// @notice The discount table: the four discounts, then the four VPFI
    ///         amounts, each a whole number of {TABLE_UNIT} that fits 48 bits
    ///         (the setter checks both).
    function packTable(uint256 discounts, uint256 t1, uint256 t2, uint256 t3, uint256 t4)
        internal
        pure
        returns (uint256)
    {
        return discounts | (t1 / TABLE_UNIT) << 64 | (t2 / TABLE_UNIT) << 112 | (t3 / TABLE_UNIT) << 160
            | (t4 / TABLE_UNIT) << 208;
    }

    function _part(uint256 word, uint256 i) private pure returns (uint256) {
        return (word >> (16 * i)) & 0xffff;
    }

    function _threshold(uint256 word, uint256 i) private pure returns (uint256) {
        return ((word >> (64 + 48 * i)) & 0xffffffffffff) * TABLE_UNIT;
    }

    /// @notice The packed figure of `fee` while it was never set.
    function defaultOf(Fee fee) internal pure returns (uint256) {
        if (fee == Fee.OpeningFee) {
            return pack4(
                LibVaipakam.LIF_FIRST_PERIOD_BPS_DEFAULT,
                LibVaipakam.LIF_FIRST_PERIOD_DAYS_DEFAULT,
                LibVaipakam.LIF_YEARLY_BPS_DEFAULT,
                YEARLY_LIMIT_BPS_DEFAULT
            );
        }
        if (fee == Fee.InterestShare) return LibVaipakam.TREASURY_FEE_BPS;
        if (fee == Fee.HandlingFee) return LibVaipakam.LIQUIDATION_HANDLING_FEE_BPS;
        if (fee == Fee.CallerReward) return pack2(REWARD_BASE_BPS_DEFAULT, LibVaipakam.MAX_LIQUIDATOR_INCENTIVE_BPS);
        if (fee == Fee.FallbackSplit) {
            return pack2(LibVaipakam.FALLBACK_LENDER_BONUS_BPS, LibVaipakam.FALLBACK_TREASURY_BPS);
        }
        if (fee == Fee.MatchFee) return LibVaipakam.DEFAULT_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG;
        if (fee == Fee.NotificationFee) return LibVaipakam.NOTIFICATION_FEE_DEFAULT;
        if (fee == Fee.InvitedReduction) return LibVaipakam.REFERRAL_CUT_BPS_DEFAULT;
        if (fee == Fee.DiscountTable) {
            return packTable(
                pack4(
                    LibVaipakam.VPFI_TIER1_DISCOUNT_BPS,
                    LibVaipakam.VPFI_TIER2_DISCOUNT_BPS,
                    LibVaipakam.VPFI_TIER3_DISCOUNT_BPS,
                    LibVaipakam.VPFI_TIER4_DISCOUNT_BPS
                ),
                LibVaipakam.VPFI_TIER1_MIN,
                LibVaipakam.VPFI_TIER2_MIN,
                LibVaipakam.VPFI_TIER3_MIN,
                LibVaipakam.VPFI_TIER4_THRESHOLD
            );
        }
        return 0; // FlashPlatformShare, AssetRewardCap
    }

    // ── Storage ─────────────────────────────────────────────────────────

    /// @dev Move a waiting figure whose date has passed into place.
    function _takeOver(State memory st, Fee fee) private view returns (bool due) {
        if (!st.set) st.level = defaultOf(fee);
        due = st.effectiveAt != 0 && block.timestamp >= st.effectiveAt;
        if (due) (st.level, st.waiting, st.effectiveAt) = (st.waiting, 0, 0);
    }

    function _slot(Fee fee, address asset) private view returns (LibVaipakam.FeeLevel storage) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return fee == Fee.AssetRewardCap ? s.assetRewardCap[asset] : s.feeLevels[uint256(fee)];
    }

    function _load(Fee fee, address asset) private view returns (State memory st) {
        if (fee == Fee.DiscountTable) {
            LibVaipakam.FeeTable storage t = LibVaipakam.storageSlot().discountTable;
            return State(t.level, t.waiting, t.effectiveAt, t.set);
        }
        LibVaipakam.FeeLevel storage f = _slot(fee, asset);
        return State(f.level, f.waiting, f.effectiveAt, f.set);
    }

    function _store(Fee fee, address asset, State memory st) private {
        if (fee == Fee.DiscountTable) {
            LibVaipakam.storageSlot().discountTable =
                LibVaipakam.FeeTable(st.level, st.waiting, st.effectiveAt, st.set);
            return;
        }
        LibVaipakam.FeeLevel storage f = _slot(fee, asset);
        f.level = uint96(st.level);
        f.waiting = uint96(st.waiting);
        f.effectiveAt = uint56(st.effectiveAt);
        f.set = st.set;
    }
}
