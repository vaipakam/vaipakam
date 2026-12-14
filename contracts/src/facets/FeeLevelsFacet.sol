// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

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
 * @notice #3649 / #4226 — the loan opening fee
 *         (`docs/DesignsAndPlans/FeeLevelsDesign.md`): its three settings and
 *         the views that state the fee for a principal and a term; the
 *         matcher's slice of it ({LibFeeShares}); the split of the remainder
 *         and of the interest share between the treasury and the reserve
 *         ({LibFeeFloor}); and the one read of every fee setting in force
 *         with its limits ({getFeeSettings}). The amount's rule is
 *         {LibInitiationFee}; every charger and preview reads it.
 * @dev    Part of the Diamond Standard (EIP-2535). Its own facet because
 *         `ConfigFacet` had about 500 bytes of EIP-170 room. Since #4226 all
 *         three settings of the opening fee, the first-period rate included,
 *         are set here and only here.
 */
contract FeeLevelsFacet is DiamondAccessControl {
    /// @notice #4226 — an opening-fee setting is outside its bounds: the
    ///         first-period rate above {MAX_FIRST_PERIOD_BPS}, the first period
    ///         outside {MIN_FIRST_PERIOD_DAYS}..{MAX_FIRST_PERIOD_DAYS} days, or
    ///         the yearly rate above {MAX_YEARLY_BPS}.
    error InvalidLoanInitiationFee(uint256 firstPeriodBps, uint256 firstPeriodDays, uint256 yearlyBps);

    /// @notice #4226 — the opening fee's settings changed, from the old
    ///         values in force (defaults resolved) to the new ones.
    /// @custom:event-category informational/config
    event LoanInitiationFeeSet(
        address indexed by,
        uint16 oldFirstPeriodBps,
        uint16 oldFirstPeriodDays,
        uint16 oldYearlyBps,
        uint16 newFirstPeriodBps,
        uint16 newFirstPeriodDays,
        uint16 newYearlyBps
    );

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
        uint256 maxSliceBps;
        uint256 maxSlicesSumBps;
        uint256 maxInvitedReductionBps;
        uint256 minReferralPeriodDays;
        uint256 maxReferralPeriodDays;
        uint256 minRemainderTreasuryBps;
        uint256 maxRemainderTreasuryBps;
        uint256 maxInterestFloorBps;
    }

    /// @dev #4226 — the opening fee's bounds (owner decision 2026-12-02):
    ///      first-period rate 0 to 0.5%, first period 7 to 90 days, yearly
    ///      rate 0 to 2%. Inside them the fee at the longest term the
    ///      platform admits (`MAX_OFFER_DURATION_DAYS_CEIL`) is under 25%,
    ///      well below the 50% ceiling every protocol fee shares; a test
    ///      pins it, so the setter needs no separate ceiling check.
    uint16 private constant MAX_FIRST_PERIOD_BPS = 50;
    uint16 private constant MIN_FIRST_PERIOD_DAYS = 7;
    uint16 private constant MAX_FIRST_PERIOD_DAYS = 90;
    uint16 private constant MAX_YEARLY_BPS = 200;
    /// @dev The interest floor's outer bound (#3649 stage 3): 5% of the
    ///      interest. Inside it the half rule binds: it may not exceed half
    ///      the interest share (checked here against the share in force, and
    ///      by `ConfigFacet.setTreasuryFeeBps` against the floor in force), so
    ///      the reserve's part of an interest share never closes.
    uint256 private constant MAX_INTEREST_FLOOR_BPS = 500;

    /**
     * @notice #4226 — set the opening fee's three settings: the first-period
     *         rate (bps), the first period (days) and the yearly rate (bps).
     *         A loan up to the first period pays the first-period rate by the
     *         day; past it, the first-period rate plus the yearly rate by the
     *         day. Zero is a valid rate. Every call sets all three.
     * @dev    ADMIN_ROLE (the Timelock after handover). A loan's fee is fixed
     *         when it opens, so a change never reprices an open loan; an
     *         extension's added fee is priced on the settings in force when
     *         it takes effect. Refuses a value outside its bound
     *         ({InvalidLoanInitiationFee}).
     */
    function setLoanInitiationFee(uint16 firstPeriodBps, uint16 firstPeriodDays, uint16 yearlyBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (
            firstPeriodBps > MAX_FIRST_PERIOD_BPS || firstPeriodDays < MIN_FIRST_PERIOD_DAYS
                || firstPeriodDays > MAX_FIRST_PERIOD_DAYS || yearlyBps > MAX_YEARLY_BPS
        ) revert InvalidLoanInitiationFee(firstPeriodBps, firstPeriodDays, yearlyBps);
        (uint256 oldR1, uint256 oldN, uint256 oldY) = LibInitiationFee.terms();
        LibVaipakam.storageSlot().lifTermCfg = LibVaipakam.LifTermConfig({
            firstPeriodBps: firstPeriodBps,
            firstPeriodDays: firstPeriodDays,
            yearlyBps: yearlyBps,
            set: true
        });
        emit LoanInitiationFeeSet(
            msg.sender, uint16(oldR1), uint16(oldN), uint16(oldY), firstPeriodBps, firstPeriodDays, yearlyBps
        );
    }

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
        if (2 * interestFloor > LibVaipakam.cfgTreasuryFeeBps()) {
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

    /// @notice #4226 — every fee setting in force and its limits ({FeeSettings}).
    function getFeeSettings() external view returns (FeeSettings memory f) {
        (f.firstPeriodBps, f.firstPeriodDays, f.yearlyBps) = LibInitiationFee.terms();
        f.matcherBps = LibVaipakam.cfgLifMatcherFeeBps();
        f.integratorBps = LibIntegrator.sliceBps();
        (f.invitedReductionBps, f.inviterBps) = LibReferral.rates();
        f.referralPeriodDays = LibReferral.periodDays();
        (f.remainderTreasuryBps, f.interestFloorBps) = LibFeeFloor.settings();
        f.maxFirstPeriodBps = MAX_FIRST_PERIOD_BPS;
        f.minFirstPeriodDays = MIN_FIRST_PERIOD_DAYS;
        f.maxFirstPeriodDays = MAX_FIRST_PERIOD_DAYS;
        f.maxYearlyBps = MAX_YEARLY_BPS;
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
            uint256 maxFirstPeriodBps,
            uint256 minFirstPeriodDays,
            uint256 maxFirstPeriodDays,
            uint256 maxYearlyBps
        )
    {
        (firstPeriodBps, firstPeriodDays, yearlyBps) = LibInitiationFee.terms();
        return (
            firstPeriodBps,
            firstPeriodDays,
            yearlyBps,
            MAX_FIRST_PERIOD_BPS,
            MIN_FIRST_PERIOD_DAYS,
            MAX_FIRST_PERIOD_DAYS,
            MAX_YEARLY_BPS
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
}
