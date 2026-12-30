// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibFeeLevels} from "../libraries/LibFeeLevels.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibFeeShares} from "../libraries/LibFeeShares.sol";
import {LibIntegrator} from "../libraries/LibIntegrator.sol";
import {LibReferral} from "../libraries/LibReferral.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";

/**
 * @title  FeeLevelsFacet
 * @author Vaipakam Developer Team
 * @notice Every fee the platform takes from a loan, and the one place its
 *         figures are set (PLT-130 to PLT-132): the opening fee, the share of
 *         interest, the handling fee and the caller's reward of a forced sale,
 *         the split of a close-out in kind, the internal match fee, the
 *         paid-notification fee, the VPFI discount table, the invited
 *         borrower's reduction, the platform's part of a flash fee and an
 *         asset's own limit on the caller's reward.
 *
 *         **A change that makes any of them dearer waits 30 days, and anyone
 *         can read it from the day it is announced** ({getFeeLevels}); a
 *         change that only lowers them applies at once. Every setter writes
 *         through {LibFeeLevels.write}, the one place that decides which of
 *         the two a change is, and each figure has a ceiling fixed in code
 *         ({FeeLevelView}).
 *
 *         Also here: the matcher's slice of the opening fee ({LibFeeShares})
 *         and the split of the platform's receipts between the treasury and
 *         the reserve ({LibFeeFloor}). They divide what a fee brought in and
 *         never change what anybody pays, so they apply at once.
 *
 *         Not here, each for its reason: the Full tariff (the borrower's own
 *         choice, priced in VPFI at the moment it is taken), the late fee
 *         (fixed in code), the bounds a lender's own flash fee must lie in
 *         (the lender sets that fee), and the days the discount average looks
 *         back over (they decide which tier a holding has reached).
 * @dev    Part of the Diamond Standard (EIP-2535).
 */
contract FeeLevelsFacet is DiamondAccessControl {
    /// @notice Part `part` of a fee's new figure is outside `min` to `max`, the
    ///         limits {getFeeLevels} reports for it. The ceilings are fixed in
    ///         code.
    error FeeOutOfRange(LibFeeLevels.Fee fee, uint256 part, uint256 value, uint256 min, uint256 max);

    /// @notice The four tiers' starting amounts must rise from tier to tier
    ///         (the fourth may equal the third).
    error NonMonotoneTierThresholds(uint256 t1, uint256 t2, uint256 t3, uint256 t4);
    /// @notice A higher tier must not get a smaller discount than a lower one.
    error NonMonotoneTierDiscounts(uint256 t1, uint256 t2, uint256 t3, uint256 t4);
    /// @notice A tier's starting amount must be a whole number of `unit` and
    ///         at most `max`, so the figure stored is the figure set.
    error TierThresholdNotExact(uint256 threshold, uint256 unit, uint256 max);

    /// @notice #4226 — the treasury's part of the remainder outside 25% to
    ///         75%, or the interest floor above its bound or above half the
    ///         interest share in force.
    error InvalidTreasuryFeeSplit(uint256 remainderTreasuryBps, uint256 interestFloorBps);

    /// @notice #4226 — the split between the treasury and the reserve
    ///         changed, from the old values in force (defaults resolved) to
    ///         the new ones: the treasury's part of a remainder, and the
    ///         interest floor.
    /// @custom:event-category informational/config
    event TreasuryFeeSplitSet(
        address indexed by,
        uint16 oldRemainderTreasuryBps,
        uint16 oldInterestFloorBps,
        uint16 newRemainderTreasuryBps,
        uint16 newInterestFloorBps
    );
    /// @notice #4226 — the matcher's slice changed, in basis points of the
    ///         initiation fee charged, from the old rate in force to the new.
    /// @custom:event-category informational/config
    event LifMatcherFeeBpsSet(address indexed by, uint16 oldBps, uint16 newBps);

    /// @notice #4226 — every fee setting in force (defaults resolved) and the
    ///         limits each may be set within, for the app and the site. Rates
    ///         in basis points; the slices are of the fee charged, the
    ///         invited reduction of the fee after the hold discount, the
    ///         treasury's part of the remainder, the interest floor of the
    ///         interest a treasury share is taken from.
    struct FeeSettings {
        uint256 firstPeriodBps;
        uint256 firstPeriodDays;
        uint256 yearlyBps;
        uint256 yearlyLimitBps;
        uint256 matcherBps;
        uint256 integratorBps;
        uint256 inviterBps;
        uint256 invitedReductionBps;
        uint256 referralPeriodDays;
        uint256 remainderTreasuryBps;
        uint256 interestFloorBps;
        uint256 maxFirstPeriodBps;
        uint256 minFirstPeriodDays;
        uint256 maxFirstPeriodDays;
        uint256 maxYearlyBps;
        uint256 maxYearlyLimitBps;
        uint256 maxSliceBps;
        uint256 maxSlicesSumBps;
        uint256 maxInvitedReductionBps;
        uint256 minReferralPeriodDays;
        uint256 maxReferralPeriodDays;
        uint256 minRemainderTreasuryBps;
        uint256 maxRemainderTreasuryBps;
        uint256 maxInterestFloorBps;
    }

    /**
     * @notice One fee, as {getFeeLevels} reports it.
     * @param fee         Which fee. The parts of each list are, in order:
     *                    OpeningFee: first-period rate, first period in days,
     *                    yearly rate, the most in a year; CallerReward: the
     *                    base the slippage is taken from, the most;
     *                    FallbackSplit: the lender's extra, the platform's;
     *                    DiscountTable: the four discounts, then the four
     *                    tiers' starting amounts; every other fee has one.
     *                    Rates in basis points; the notification fee and the
     *                    tiers in VPFI (18 decimals).
     * @param inForce     The figure in force now.
     * @param min         The least each part may be set to.
     * @param max         The most each part may be set to. For the tiers'
     *                    starting amounts, the largest figure that can be
     *                    recorded: they have no ceiling of their own.
     * @param waiting     An announced change that has not applied yet; empty
     *                    when there is none.
     * @param effectiveAt When it applies; 0 when there is none.
     * @param isSet       Whether the figure in force was set, rather than being
     *                    the default.
     */
    struct FeeLevelView {
        LibFeeLevels.Fee fee;
        uint256[] inForce;
        uint256[] min;
        uint256[] max;
        uint256[] waiting;
        uint64 effectiveAt;
        bool isSet;
    }

    /// @dev The interest floor's outer bound (#3649 stage 3): 5% of the
    ///      interest. Inside it the half rule binds: it may not exceed half
    ///      the interest share (checked here against the share in force, and
    ///      by {setTreasuryFeeBps} against the floor in force), so
    ///      the reserve's part of an interest share never closes.
    uint256 private constant MAX_INTEREST_FLOOR_BPS = 500;
    /// @dev The largest tier start the table can record exactly.
    uint256 private constant MAX_TIER_THRESHOLD = uint256(type(uint48).max) * LibFeeLevels.TABLE_UNIT;

    // ── The fee setters ─────────────────────────────────────────────────

    /**
     * @notice #4226 / #4536 — set the opening fee: the first-period rate (bps),
     *         the first period (days), the yearly rate (bps) and the most the
     *         fee may come to in a year (bps). A loan up to the first period
     *         pays the first-period rate by the day; past it, the first-period
     *         rate plus the yearly rate by the day; and never more than the
     *         yearly limit by the day. Zero is a valid rate, and a valid limit
     *         (then nothing is charged). Every call sets all four, and one
     *         part that rises makes the whole change wait. A shorter first
     *         period is a rise: the same rate is then reached sooner.
     * @dev    ADMIN_ROLE (the Timelock after handover). A loan's fee is fixed
     *         when it opens, so a change never reprices an open loan; an
     *         extension's added fee is priced on the settings in force when
     *         it takes effect.
     */
    function setLoanInitiationFee(
        uint16 firstPeriodBps,
        uint16 firstPeriodDays,
        uint16 yearlyBps,
        uint16 yearlyLimitBps
    ) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(
            LibFeeLevels.Fee.OpeningFee, LibFeeLevels.pack4(firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps)
        );
    }

    /**
     * @notice Set the platform's share of a lender's interest. 0 restores the
     *         default (10%). At most 15%, and at least twice the interest
     *         floor in force (`ShortfallReserveDesign` section 8).
     * @dev    ADMIN_ROLE. A loan keeps the share recorded when it opened; a
     *         sale of the loan may lower it ({LibLoanFees}).
     */
    function setTreasuryFeeBps(uint16 treasuryFeeBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(LibFeeLevels.Fee.InterestShare, _orDefault(LibFeeLevels.Fee.InterestShare, treasuryFeeBps));
    }

    /// @notice Set the platform's fee on a forced sale, in basis points of the
    ///         debt it settles. 0 restores the default (2%). At most 3%.
    /// @dev    ADMIN_ROLE. Loans opened after it applies carry it.
    function setLiquidationHandlingFeeBps(uint16 handlingFeeBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(LibFeeLevels.Fee.HandlingFee, _orDefault(LibFeeLevels.Fee.HandlingFee, handlingFeeBps));
    }

    /// @notice Set the reward of whoever runs a forced sale: `baseBps` less
    ///         the sale's realized slippage, at most `mostBps`, both in basis
    ///         points. 0 restores that part's default (6%, 3%). At most 10%
    ///         and 4%.
    /// @dev    ADMIN_ROLE. Loans opened after it applies carry it.
    function setCallerReward(uint16 baseBps, uint16 mostBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        (uint256 b, uint256 m) = _pairOrDefault(LibFeeLevels.Fee.CallerReward, baseBps, mostBps);
        _set(LibFeeLevels.Fee.CallerReward, LibFeeLevels.pack2(b, m));
    }

    /// @notice Set what a close-out in kind adds to the debt, in basis points
    ///         of the principal: the lender's extra and the platform's part. 0
    ///         restores that part's default (3%, 2%). At most 5% and 3%, so 8%
    ///         together.
    /// @dev    ADMIN_ROLE. A loan keeps the split recorded when it opened.
    function setFallbackSplit(uint16 lenderBonusBps, uint16 treasuryBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        (uint256 l, uint256 t) = _pairOrDefault(LibFeeLevels.Fee.FallbackSplit, lenderBonusBps, treasuryBps);
        _set(LibFeeLevels.Fee.FallbackSplit, LibFeeLevels.pack2(l, t));
    }

    /// @notice Set the fee a loan pays when its collateral is matched against
    ///         another loan's, in basis points of what the match clears: 0 to
    ///         3%, and 0 is a real rate (no fee).
    /// @dev    ADMIN_ROLE. Loans opened after it applies carry it.
    function setInternalMatchFeeBps(uint16 feeBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(LibFeeLevels.Fee.MatchFee, feeBps);
    }

    /// @notice Set the flat fee for paid notifications, in VPFI (18 decimals),
    ///         charged once per loan side. 0 restores the default (0.5 VPFI).
    ///         Between 0.1 and 5 VPFI.
    /// @dev    ADMIN_ROLE. Every bill also stays inside the user's own consent
    ///         ({LibNotificationFee}).
    function setNotificationFee(uint256 newFeeVpfi1e18) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(LibFeeLevels.Fee.NotificationFee, _orDefault(LibFeeLevels.Fee.NotificationFee, newFeeVpfi1e18));
    }

    /**
     * @notice Set the VPFI discount table: each tier's discount in basis points
     *         and the holding at which each tier starts, in VPFI (18
     *         decimals). 0 in a place restores that place's default. A higher
     *         tier may not get a smaller discount, and the tiers must start at
     *         rising amounts. The whole table is one figure: when one discount
     *         falls or one tier starts higher, the whole change waits.
     * @dev    ADMIN_ROLE. The table's version rises when a new table applies
     *         ({LibFeeLevels.tableVersion}), which tells the other networks
     *         to drop what they remembered.
     */
    function setVpfiDiscountTable(uint16[4] calldata discounts, uint256[4] calldata thresholds)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        uint256[] memory dflt =
            LibFeeLevels.parts(LibFeeLevels.Fee.DiscountTable, LibFeeLevels.defaultOf(LibFeeLevels.Fee.DiscountTable));
        uint256[4] memory d;
        uint256[4] memory t;
        for (uint256 i; i < 4; ++i) {
            d[i] = discounts[i] == 0 ? dflt[i] : discounts[i];
            t[i] = thresholds[i] == 0 ? dflt[i + 4] : thresholds[i];
            if (t[i] % LibFeeLevels.TABLE_UNIT != 0 || t[i] > MAX_TIER_THRESHOLD) {
                revert TierThresholdNotExact(t[i], LibFeeLevels.TABLE_UNIT, MAX_TIER_THRESHOLD);
            }
        }
        if (!(d[0] <= d[1] && d[1] <= d[2] && d[2] <= d[3])) revert NonMonotoneTierDiscounts(d[0], d[1], d[2], d[3]);
        if (!(t[0] < t[1] && t[1] < t[2] && t[2] <= t[3])) revert NonMonotoneTierThresholds(t[0], t[1], t[2], t[3]);
        _set(
            LibFeeLevels.Fee.DiscountTable,
            LibFeeLevels.packTable(LibFeeLevels.pack4(d[0], d[1], d[2], d[3]), t[0], t[1], t[2], t[3])
        );
    }

    /// @notice Set what an invited borrower pays less, in basis points of the
    ///         opening fee after the hold discount: 0 to 30%, and 0 is a real
    ///         rate. A smaller reduction is a rise, so it waits.
    /// @dev    ADMIN_ROLE. The inviter's own slice is
    ///         `ReferralFacet.setInviterShareBps`.
    function setInvitedReductionBps(uint16 reductionBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(LibFeeLevels.Fee.InvitedReduction, reductionBps);
    }

    /// @notice Set the platform's part of a flash fee, in basis points of the
    ///         fee (#4150): 0 (the default: the lender keeps all of it) up to
    ///         the share of interest in force. A later cut of that share caps
    ///         the part a draw takes.
    /// @dev    ADMIN_ROLE. The part comes out of the lender's fee.
    function setFlashPlatformShareBps(uint16 shareBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        _set(LibFeeLevels.Fee.FlashPlatformShare, shareBps);
    }

    /// @notice Set `asset`'s own limit on the caller's reward when it is the
    ///         collateral, in basis points: at most the most in force. 0 means
    ///         the asset has no limit of its own, so setting 0 over a limit is
    ///         a rise.
    /// @dev    RISK_ADMIN_ROLE. Loans opened after it applies carry it, a
    ///         basket the lowest of its assets'.
    function setAssetRewardCapBps(address asset, uint16 capBps) external onlyRole(LibAccessControl.RISK_ADMIN_ROLE) {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAsset();
        _requireInRange(LibFeeLevels.Fee.AssetRewardCap, capBps);
        LibFeeLevels.write(LibFeeLevels.Fee.AssetRewardCap, asset, capBps);
    }

    // ── How a receipt is divided ────────────────────────────────────────

    /**
     * @notice #4226 — set how the fees that feed the reserve are divided
     *         between the treasury and the reserve
     *         (`ShortfallReserveDesign.md` section 8): the treasury's part of
     *         an initiation fee's remainder and of an extension's added fee,
     *         25% to 75%; and the treasury's floor on its share of interest,
     *         a share of the interest (0 restores the 1% default), at most 5%
     *         and at most half the interest share in force.
     * @dev    ADMIN_ROLE (the Timelock after handover). A change applies to
     *         fees collected after it and never touches one already
     *         collected; it moves no amount a user pays, only how the
     *         treasury's receipt is split.
     */
    function setTreasuryFeeSplit(uint16 remainderTreasuryBps, uint16 interestFloorBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            remainderTreasuryBps < LibVaipakam.FEE_REMAINDER_TREASURY_BPS_MIN
                || remainderTreasuryBps > LibVaipakam.FEE_REMAINDER_TREASURY_BPS_MAX
                || interestFloorBps > MAX_INTEREST_FLOOR_BPS
        ) revert InvalidTreasuryFeeSplit(remainderTreasuryBps, interestFloorBps);
        (uint256 oldRemainder, uint256 oldInterest) = LibFeeFloor.settings();
        LibVaipakam.FeeFloorConfig storage c = LibVaipakam.storageSlot().feeFloorCfg;
        c.remainderTreasuryBps = remainderTreasuryBps;
        c.interestBps = interestFloorBps;
        (, uint256 interestFloor) = LibFeeFloor.settings();
        if (2 * interestFloor > LibFeeLevels.interestShareBps()) {
            revert InvalidTreasuryFeeSplit(remainderTreasuryBps, interestFloor);
        }
        emit TreasuryFeeSplitSet(
            msg.sender, uint16(oldRemainder), uint16(oldInterest), remainderTreasuryBps, uint16(interestFloor)
        );
    }

    /**
     * @notice #4226 — set the matcher's slice of the initiation fee charged,
     *         paid when a matcher made the fill, in basis points, 0 to 30%.
     *         Zero is a rate (no slice).
     * @dev    ADMIN_ROLE. Refused with `LibFeeShares.SlicesAboveLimit` when
     *         the matcher's, integrator's and inviter's slices together would
     *         pass 50%, so the remainder is never under half of the fee
     *         charged. Read it with `ConfigFacet.getLifMatcherFeeBps` or
     *         {getFeeSettings}. Applies to fees collected after it.
     */
    function setLifMatcherFeeBps(uint16 newBps) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibFeeShares.requireSliceInLimit(newBps);
        uint256 oldBps = LibVaipakam.cfgLifMatcherFeeBps();
        LibVaipakam.FeeShareConfig storage c = LibVaipakam.storageSlot().feeShareCfg;
        c.matcherBps = newBps;
        c.matcherSet = true;
        LibFeeShares.requireSlicesFit();
        emit LifMatcherFeeBpsSet(msg.sender, uint16(oldBps), newBps);
    }

    /// @notice The split in force, defaults resolved, in basis points: the
    ///         treasury's part of a remainder, and the interest floor.
    function getTreasuryFeeSplit() external view returns (uint256 remainderTreasuryBps, uint256 interestFloorBps) {
        return LibFeeFloor.settings();
    }

    /// @notice Every fee, each with the figure in force, its limits and any
    ///         announced rise with its date. An asset's own limit on the
    ///         caller's reward is per asset: {getAssetRewardCap}.
    function getFeeLevels() external view returns (FeeLevelView[] memory v) {
        // The per-asset limit is the enum's last member.
        uint256 n = LibFeeLevels.FEE_COUNT - 1;
        v = new FeeLevelView[](n);
        for (uint256 i; i < n; ++i) v[i] = _view(LibFeeLevels.Fee(i), address(0));
    }

    /// @notice `asset`'s own limit on the caller's reward, as {getFeeLevels}
    ///         reports a fee; 0 in force means it has none.
    function getAssetRewardCap(address asset) external view returns (FeeLevelView memory) {
        return _view(LibFeeLevels.Fee.AssetRewardCap, asset);
    }

    /// @notice Whether an announced rise of any fee has not applied yet. The
    ///         launch check refuses to open a network while one waits.
    function isFeeRiseWaiting() external view returns (bool) {
        return LibFeeLevels.anyWaiting();
    }

    /// @notice #4226 — every setting of the opening fee and of how receipts
    ///         are divided, in force, with its limits ({FeeSettings}).
    function getFeeSettings() external view returns (FeeSettings memory f) {
        (f.firstPeriodBps, f.firstPeriodDays, f.yearlyBps, f.yearlyLimitBps) = LibInitiationFee.terms();
        f.matcherBps = LibVaipakam.cfgLifMatcherFeeBps();
        f.integratorBps = LibIntegrator.sliceBps();
        (f.invitedReductionBps, f.inviterBps) = LibReferral.rates();
        f.referralPeriodDays = LibReferral.periodDays();
        (f.remainderTreasuryBps, f.interestFloorBps) = LibFeeFloor.settings();
        f.maxFirstPeriodBps = LibFeeLevels.MAX_FIRST_PERIOD_BPS;
        f.minFirstPeriodDays = LibFeeLevels.MIN_FIRST_PERIOD_DAYS;
        f.maxFirstPeriodDays = LibFeeLevels.MAX_FIRST_PERIOD_DAYS;
        f.maxYearlyBps = LibFeeLevels.MAX_YEARLY_BPS;
        f.maxYearlyLimitBps = LibFeeLevels.MAX_YEARLY_LIMIT_BPS;
        f.maxSliceBps = LibVaipakam.FEE_SLICE_BPS_MAX;
        f.maxSlicesSumBps = LibVaipakam.FEE_SLICES_SUM_BPS_MAX;
        f.maxInvitedReductionBps = LibVaipakam.REFERRAL_RATE_BPS_MAX;
        f.minReferralPeriodDays = LibVaipakam.REFERRAL_PERIOD_DAYS_MIN;
        f.maxReferralPeriodDays = LibVaipakam.REFERRAL_PERIOD_DAYS_MAX;
        f.minRemainderTreasuryBps = LibVaipakam.FEE_REMAINDER_TREASURY_BPS_MIN;
        f.maxRemainderTreasuryBps = LibVaipakam.FEE_REMAINDER_TREASURY_BPS_MAX;
        f.maxInterestFloorBps = MAX_INTEREST_FLOOR_BPS;
    }

    /// @notice #4226 — the opening fee's settings in force (defaults
    ///         resolved) and the bounds each may be set within.
    function getLoanInitiationFee()
        external
        view
        returns (
            uint256 firstPeriodBps,
            uint256 firstPeriodDays,
            uint256 yearlyBps,
            uint256 yearlyLimitBps,
            uint256 maxFirstPeriodBps,
            uint256 minFirstPeriodDays,
            uint256 maxFirstPeriodDays,
            uint256 maxYearlyBps,
            uint256 maxYearlyLimitBps
        )
    {
        (firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps) = LibInitiationFee.terms();
        return (
            firstPeriodBps,
            firstPeriodDays,
            yearlyBps,
            yearlyLimitBps,
            LibFeeLevels.MAX_FIRST_PERIOD_BPS,
            LibFeeLevels.MIN_FIRST_PERIOD_DAYS,
            LibFeeLevels.MAX_FIRST_PERIOD_DAYS,
            LibFeeLevels.MAX_YEARLY_BPS,
            LibFeeLevels.MAX_YEARLY_LIMIT_BPS
        );
    }

    /**
     * @notice The initiation fee a loan of `principal` and agreed term
     *         `termDays` pays before any discount, as an amount and as a rate.
     * @return fee         The amount, in the lending asset's units.
     * @return rateBpsDown The rate in whole basis points, rounded down.
     * @return rateBpsUp   The rate in whole basis points, rounded up (what a
     *                     signed order's fee cap is compared with).
     */
    function quoteLoanInitiationFee(uint256 principal, uint256 termDays)
        external
        view
        returns (uint256 fee, uint256 rateBpsDown, uint256 rateBpsUp)
    {
        fee = LibInitiationFee.feeOf(principal, termDays);
        rateBpsDown = LibInitiationFee.rateBpsDown(termDays);
        rateBpsUp = LibInitiationFee.rateBpsUp(termDays);
    }

    /**
     * @notice What extending loan `loanId` now, to end at `newEndTime`,
     *         would add to its initiation fee (#3649).
     * @return gross       The added fee before any discount.
     * @return fee         After the current borrower-position holder's
     *                     hold-tier discount: what the extension charges, and
     *                     what the borrower's extension limit is checked
     *                     against.
     * @return paidDays    The term the fee is paid for now.
     * @return newPaidDays The term it would be paid for after.
     * @dev    The figure holds for an extension made now; the settings, the
     *         principal outstanding, the holder's tier and paused time can
     *         move it before one lands.
     */
    function quoteExtensionFee(uint256 loanId, uint256 newEndTime)
        external
        view
        returns (uint256 gross, uint256 fee, uint256 paidDays, uint256 newPaidDays)
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (gross, paidDays, newPaidDays) = LibInitiationFee.extensionFee(loan, newEndTime);
        if (gross > 0) {
            fee = LibVPFIDiscount.borrowerLifDiscounted(
                LibPositionNFT.ownerOf(loan.borrowerTokenId),
                gross,
                loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid,
                false
            );
        }
    }

    // ── Working ─────────────────────────────────────────────────────────

    /// @dev The one way a fee's figure is set: inside its limits, then through
    ///      the rule that decides whether it waits.
    function _set(LibFeeLevels.Fee fee, uint256 next) private {
        _requireInRange(fee, next);
        LibFeeLevels.write(fee, address(0), next);
    }

    function _requireInRange(LibFeeLevels.Fee fee, uint256 next) private view {
        uint256[] memory p = LibFeeLevels.parts(fee, next);
        (uint256[] memory min, uint256[] memory max) = _limits(fee, p.length);
        for (uint256 i; i < p.length; ++i) {
            if (p[i] < min[i] || p[i] > max[i]) revert FeeOutOfRange(fee, i, p[i], min[i], max[i]);
        }
    }

    /// @dev 0 restores the default of a fee that has one part.
    function _orDefault(LibFeeLevels.Fee fee, uint256 value) private pure returns (uint256) {
        return value == 0 ? LibFeeLevels.defaultOf(fee) : value;
    }

    /// @dev The same for a fee of two parts, each on its own.
    function _pairOrDefault(LibFeeLevels.Fee fee, uint256 a, uint256 b) private pure returns (uint256, uint256) {
        uint256[] memory d = LibFeeLevels.parts(fee, LibFeeLevels.defaultOf(fee));
        return (a == 0 ? d[0] : a, b == 0 ? d[1] : b);
    }

    /// @dev The limits of each part of `fee`: the setters refuse by them and
    ///      {getFeeLevels} reports them. Fixed in code but for three that
    ///      follow another figure in force: the least share of interest (twice
    ///      the interest floor), the platform's most of a flash fee (the share
    ///      of interest) and the most an asset's own limit may be (the
    ///      caller's most).
    function _limits(LibFeeLevels.Fee fee, uint256 n)
        private
        view
        returns (uint256[] memory min, uint256[] memory max)
    {
        min = new uint256[](n);
        max = new uint256[](n);
        if (fee == LibFeeLevels.Fee.OpeningFee) {
            max[0] = LibFeeLevels.MAX_FIRST_PERIOD_BPS;
            min[1] = LibFeeLevels.MIN_FIRST_PERIOD_DAYS;
            max[1] = LibFeeLevels.MAX_FIRST_PERIOD_DAYS;
            max[2] = LibFeeLevels.MAX_YEARLY_BPS;
            max[3] = LibFeeLevels.MAX_YEARLY_LIMIT_BPS;
        } else if (fee == LibFeeLevels.Fee.InterestShare) {
            (, uint256 interestFloor) = LibFeeFloor.settings();
            min[0] = 2 * interestFloor;
            max[0] = LibFeeLevels.MAX_INTEREST_SHARE_BPS;
        } else if (fee == LibFeeLevels.Fee.HandlingFee) {
            max[0] = LibFeeLevels.MAX_HANDLING_FEE_BPS;
        } else if (fee == LibFeeLevels.Fee.CallerReward) {
            max[0] = LibFeeLevels.MAX_REWARD_BASE_BPS;
            max[1] = LibFeeLevels.MAX_REWARD_MOST_BPS;
        } else if (fee == LibFeeLevels.Fee.FallbackSplit) {
            max[0] = LibFeeLevels.MAX_FALLBACK_LENDER_BPS;
            max[1] = LibFeeLevels.MAX_FALLBACK_TREASURY_BPS;
        } else if (fee == LibFeeLevels.Fee.MatchFee) {
            max[0] = LibVaipakam.MAX_INTERNAL_MATCH_INCENTIVE_BPS_PER_LEG;
        } else if (fee == LibFeeLevels.Fee.NotificationFee) {
            min[0] = LibVaipakam.MIN_NOTIFICATION_FEE_FLOOR;
            max[0] = LibVaipakam.MAX_NOTIFICATION_FEE_CEIL;
        } else if (fee == LibFeeLevels.Fee.DiscountTable) {
            for (uint256 i; i < 4; ++i) {
                max[i] = LibFeeLevels.MAX_DISCOUNT_BPS;
                max[i + 4] = MAX_TIER_THRESHOLD;
            }
        } else if (fee == LibFeeLevels.Fee.InvitedReduction) {
            max[0] = LibVaipakam.REFERRAL_RATE_BPS_MAX;
        } else if (fee == LibFeeLevels.Fee.FlashPlatformShare) {
            max[0] = LibFeeLevels.interestShareBps();
        } else {
            (, max[0]) = LibFeeLevels.callerReward();
        }
    }

    function _view(LibFeeLevels.Fee fee, address asset) private view returns (FeeLevelView memory v) {
        (uint256 level, uint256 waiting, uint64 at, bool isSet) = LibFeeLevels.view_(fee, asset);
        v.fee = fee;
        v.inForce = LibFeeLevels.parts(fee, level);
        (v.min, v.max) = _limits(fee, v.inForce.length);
        if (at != 0) v.waiting = LibFeeLevels.parts(fee, waiting);
        v.effectiveAt = at;
        v.isSet = isSet;
    }
}
