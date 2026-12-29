// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibGraceSchedule} from "../libraries/LibGraceSchedule.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibConfidenceTier} from "../libraries/LibConfidenceTier.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibNumeraireValueRead} from "../libraries/LibNumeraireValueRead.sol";
import {LibCollateralStamp} from "../libraries/LibCollateralStamp.sol";
import {LibLoanFigures} from "../libraries/LibLoanFigures.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibPledgeRecord} from "../libraries/LibPledgeRecord.sol";

/**
 * @title CollateralConcentrationFacet
 * @author Vaipakam Developer Team
 * @notice #3685 — how much of one collateral asset is pledged across the
 *         whole platform, and the graded response to it.
 *
 *         Each loan is judged alone when it opens: its collateral must be
 *         liquid and its size fits the depth its liquidity tier measured.
 *         Nothing looked at the total. When a great deal of one asset is
 *         pledged and its price falls, many loans need a sale into the same
 *         market at once. This facet measures that:
 *
 *           ratio = value of the asset pledged under open loans
 *                   / the sale size of the lower of its measured and proven
 *                     tiers (the floor size where either is none)
 *
 *         #4164 — the size is the exposure limit's (PRC-540, PRC-631), not
 *         the effective tier's: it does not lapse, so a lapse of the
 *         confidence tier (silence) raises no ratio, lowers no cap a second
 *         time and marks no loan for its life. A real fall in depth (the
 *         measured tier) and a lowering by governance (the proven tier)
 *         still reach it.
 *
 *         and answers with three steps that apply to NEW loans only, judged
 *         when a loan opens:
 *           - at or above Caution (default 2x): the app warns, and the loan
 *             is recorded as not eligible for the shortfall reserve;
 *           - at or above High (default 3x): the loan-opening LTV cap is the
 *             next lower tier's cap; for the lowest liquid tier, that tier's
 *             cap less a governed step.
 *         An open loan is never changed by a later rise in the ratio.
 *
 *         #4164 (PRC-540) — above the graded response, the exposure limit:
 *         no loan opening may take the value pledged in one asset past
 *         [PRM-066] times the size of the lower of its MEASURED tier and its
 *         PROVEN tier (the floor size where either is none). The measured
 *         tier is read live and the proven tier never lapses, so silence
 *         refuses nothing here and adds no room. A step past it reverts
 *         `ExposureLimitReached(asset, roomLeft, pledging)`. Only what a step
 *         adds counts: a refinance and a lender-sale vehicle count the
 *         increase over the loan they replace, and a top-up, a cure or a
 *         repayment never asks.
 *
 *         PRC-663 — the lending limit: the same bound for the asset LENT. No
 *         opening may take the priced principal owed in one asset past
 *         [PRM-158] times the size of its lower tier; a step past it reverts
 *         `LendingLimitReached(asset, roomLeft, lending)`.
 *
 * @dev    The ONE host of the concentration rule. Every loan-opening path
 *         and every preview reads its figures through {newLoanFigures}
 *         (LoanFacet's admission gate and stamp, OfferPreviewFacet's match
 *         bounds, the offer-create bounds in LibRiskMath, the offer book's
 *         logical amount ceiling), so a fill that the lowered cap refuses is
 *         refused by the existing check with the existing reason, and the
 *         previews agree with execution. The pledged total is written only by
 *         LibEncumbrance, beside every collateral lien change. Settings are
 *         ADMIN_ROLE (the Timelock after handover), bounded. Design:
 *         `CollateralConcentrationDesign.md`.
 */
contract CollateralConcentrationFacet is DiamondAccessControl {
    /// @notice One collateral asset's concentration, as a loan opening now
    ///         would see it.
    /// @param pledged      The amount pledged under live collateral liens, in
    ///                     the asset's own units.
    /// @param pledgedValue Its value at the oracle, 1e18 numeraire (0 when
    ///                     unpriced).
    /// @param tier         The asset's own effective liquidity tier. A loan's
    ///                     tier also depends on the asset it lends.
    /// @param depthRef     The sale size the ratio is measured against: that
    ///                     of the lower of the measured and proven tiers, 1e18
    ///                     numeraire.
    /// @param ratioX100    `pledgedValue / depthRef`, in hundredths.
    /// @param cautionX100  The Caution threshold in force for the asset.
    /// @param highX100     The High threshold in force for the asset.
    /// @param level        `CONCENTRATION_NORMAL` / `_CAUTION` / `_HIGH`.
    /// @param priced       False when the asset's price could not be read: the
    ///                     value, ratio and level are then unknown and read 0,
    ///                     and a loan opening would fail its own price read.
    /// @param regimeCapBps The most a new loan may borrow under the current
    ///                     regime before concentration: the tiered cap, or,
    ///                     untiered, the lower of the asset's ceiling and the
    ///                     LTV the HF admission floor allows.
    /// @param loweredCapBps The lowered tier cap the High level holds a new
    ///                     loan to.
    /// @param capBps       The cap a loan opening now is held to.
    /// @param loweredCapBinds True when the level is High AND the lowered cap
    ///                     is below the regime cap, so it actually lowers what
    ///                     a new loan may borrow. At High with this false (for
    ///                     example a tier-3 asset in the untiered regime, whose
    ///                     next tier's cap is above what the HF floor already
    ///                     allows), the level changes no cap and nothing may
    ///                     say it does.
    /// @param short        #4399 (PRC-636) — the asset's pledged total is
    ///                     short: new loans that add to it are stopped until
    ///                     the record is corrected, and one that adds nothing
    ///                     has the High response (`level` High, the lowered
    ///                     cap), whatever the ratio reads.
    struct Concentration {
        uint256 pledged;
        uint256 pledgedValue;
        uint8 tier;
        uint256 depthRef;
        uint256 ratioX100;
        uint16 cautionX100;
        uint16 highX100;
        uint8 level;
        bool priced;
        uint256 regimeCapBps;
        uint256 loweredCapBps;
        uint256 capBps;
        bool loweredCapBinds;
        bool short;
    }

    /// @notice One collateral asset's room under the exposure limit
    ///         (#4164, PRC-540), as a loan opening now would see it.
    /// @param pledged       The amount pledged under live collateral liens.
    /// @param pledgedValue  Its value at the oracle, 1e18 numeraire (0 when
    ///                      unpriced).
    /// @param measuredTier  The asset's measured tier, read live (PRC-520).
    /// @param provenTier    The asset's proven tier (PRC-542).
    /// @param depthTier     The lower of the two: the tier the limit sizes
    ///                      from (0 = the floor size).
    /// @param depthRef      The size of `depthTier`, 1e18 numeraire.
    /// @param limitX100     The exposure limit in force, hundredths of a
    ///                      multiple of `depthRef`.
    /// @param limitValue    `depthRef * limitX100 / 100`, 1e18 numeraire.
    /// @param limitAmount   The limit in the asset's own units, at the
    ///                      oracle now (rounded down): the most the pledged
    ///                      total may reach (0 when unpriced).
    /// @param roomValue     What may still be pledged, 1e18 numeraire (0 at
    ///                      or past the limit).
    /// @param roomAmount    `limitAmount - pledged`, or 0 at or past it: a
    ///                      step adding at most this is admitted.
    /// @param priced        False when the price could not be read: the
    ///                      values and the room are then unknown and read 0.
    /// @param short         #4399 (PRC-636) — the pledged total is short: the
    ///                      asset reads as at its limit (room 0), and new
    ///                      loans that add to it are stopped until the record
    ///                      is corrected.
    struct Exposure {
        uint256 pledged;
        uint256 pledgedValue;
        uint8 measuredTier;
        uint8 provenTier;
        uint8 depthTier;
        uint256 depthRef;
        uint16 limitX100;
        uint256 limitValue;
        uint256 limitAmount;
        uint256 roomValue;
        uint256 roomAmount;
        bool priced;
        bool short;
    }

    /// @notice One lent asset's room under the lending limit (PRC-663), as a
    ///         loan opening now would see it.
    /// @param owed        The principal, without interest, that open priced
    ///                    loans owe in the asset, its own units.
    /// @param depthTier   The lower of its measured and proven tiers (0 = the
    ///                    floor size).
    /// @param limitX100   The lending limit in force, hundredths of a multiple
    ///                    of that tier's size (PRM-158).
    /// @param limitValue  The limit's value, 1e18 numeraire.
    /// @param limitAmount The limit in the asset's units at the oracle now,
    ///                    rounded down (0 when unpriced).
    /// @param roomAmount  `limitAmount - owed`, or 0 at or past it.
    /// @param priced      False when the price could not be read: the limit's
    ///                    amount and the room are then unknown and read 0.
    struct Lending {
        uint256 owed;
        uint8 depthTier;
        uint16 limitX100;
        uint256 limitValue;
        uint256 limitAmount;
        uint256 roomAmount;
        bool priced;
    }

    /// @notice The exposure limit changed (#4164, PRM-066).
    /// @custom:event-category informational/config
    event ExposureLimitSet(uint16 limitX100);

    /// @notice The platform thresholds changed.
    /// @custom:event-category informational/config
    event ConcentrationConfigSet(uint16 cautionX100, uint16 highX100, uint16 lowestTierStepBps);

    /// @notice An asset's own (tighter) thresholds changed; zero = the
    ///         platform value.
    /// @custom:event-category informational/config
    event AssetConcentrationConfigSet(address indexed asset, uint16 cautionX100, uint16 highX100);

    /// @notice Set the platform thresholds. Zero keeps a field's default.
    /// @dev    Bounds: Caution 1x..5x, High above Caution and below the exposure
    ///         limit, the lowest-tier step 5..25 percentage points.
    function setConcentrationConfig(uint16 cautionX100, uint16 highX100, uint16 lowestTierStepBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.concentrationCfg = LibVaipakam.ConcentrationConfig(cautionX100, highX100, lowestTierStepBps);
        (uint16 c, uint16 h, uint16 step) = _platform();
        _inRange("concentrationCaution", c, LibVaipakam.CONCENTRATION_CAUTION_X100_MIN, LibVaipakam.CONCENTRATION_CAUTION_X100_MAX);
        // #4164 — High sits above Caution and below the exposure limit (PRM-079).
        _inRange("concentrationHigh", h, uint256(c) + 1, uint256(LibVaipakam.cfgExposureLimitX100()) - 1);
        _inRange("concentrationStep", step, LibVaipakam.CONCENTRATION_STEP_BPS_MIN, LibVaipakam.CONCENTRATION_STEP_BPS_MAX);
        emit ConcentrationConfigSet(c, h, step);
    }

    /// @notice Give `asset` tighter thresholds than the platform's. Zero
    ///         clears a field back to the platform value.
    /// @dev    Each set field must sit within the platform bounds and at or
    ///         below the platform value now, and High above Caution. A later
    ///         platform change never loosens it: the lower of the two applies.
    function setAssetConcentrationConfig(address asset, uint16 cautionX100, uint16 highX100)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAddress();
        (uint16 pc, uint16 ph,) = _platform();
        if (cautionX100 != 0) {
            _inRange("assetConcentrationCaution", cautionX100, LibVaipakam.CONCENTRATION_CAUTION_X100_MIN, pc);
        }
        if (highX100 != 0) {
            _inRange("assetConcentrationHigh", highX100, LibVaipakam.CONCENTRATION_CAUTION_X100_MIN + 1, ph);
        }
        LibVaipakam.storageSlot().concentrationAssetCfg[asset] =
            LibVaipakam.ConcentrationConfig(cautionX100, highX100, 0);
        (uint16 c, uint16 h) = _thresholds(asset);
        if (h <= c) {
            revert IVaipakamErrors.ParameterOutOfRange(bytes32("assetConcentrationOrder"), h, uint256(c) + 1, ph);
        }
        emit AssetConcentrationConfigSet(asset, cautionX100, highX100);
    }

    /// @notice Set the exposure limit [PRM-066], in hundredths of a multiple
    ///         of the depth size. Zero restores the default (5x).
    /// @dev    Must sit above the platform High threshold and at most 20x.
    function setExposureLimit(uint16 limitX100) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().exposureLimitX100 = limitX100;
        (, uint16 h,) = _platform();
        uint16 v = LibVaipakam.cfgExposureLimitX100();
        _inRange("exposureLimit", v, uint256(h) + 1, LibVaipakam.EXPOSURE_LIMIT_X100_MAX);
        emit ExposureLimitSet(v);
    }

    /// @notice `asset`'s room under the exposure limit now (PRC-540): what
    ///         is pledged, the tiers the limit sizes from, the limit and what
    ///         may still be pledged, in value and in the asset's units.
    /// @dev    Never reverts on a missing price; it says the value is
    ///         unknown instead (`priced == false`).
    function getExposure(address asset) external view returns (Exposure memory e) {
        return _exposure(asset, _tiers(asset, true), false);
    }

    /// @notice Whether pledging `amount` more of `asset` in a new loan now
    ///         is within the exposure limit, and the room left (asset units)
    ///         when it is not. Never reverts on a missing price: unpriced
    ///         reads as not admitted, with no room known. #4399 — a short
    ///         asset reads as not admitted with no room ({getExposure} says
    ///         why).
    function previewNewExposure(address asset, uint256 amount)
        external
        view
        returns (bool admitted, uint256 roomAmount)
    {
        Exposure memory e = _exposure(asset, _tiers(asset, false), false);
        return (amount == 0 || (e.priced && amount <= e.roomAmount), e.roomAmount);
    }

    /// @notice `asset`'s room under the lending limit now (PRC-663): the
    ///         principal open priced loans owe in it, the size the limit reads
    ///         (the exposure limit's), the limit and what may still be lent.
    /// @dev    Never reverts on a missing price; it says the value is
    ///         unknown instead (`priced == false`).
    function getLending(address asset) external view returns (Lending memory) {
        return _lending(asset, _tiers(asset, true), false);
    }

    /// @notice Whether a loan opened now from `offerId` (0 = an offer not yet
    ///         stored), lending `principal` of `lendingAsset`, would pass the
    ///         lending limit, by the rule {openingFigures} applies, and the
    ///         room left. For a priced loan only: the caller knows whether it
    ///         would be one. A missing price reads as refused.
    function previewLendingRoom(uint256 offerId, address lendingAsset, uint256 principal)
        external
        view
        returns (bool admitted, uint256 roomAmount)
    {
        uint256 added = _addedPrincipal(LibVaipakam.storageSlot(), offerId, lendingAsset, principal);
        Lending memory l = _lending(lendingAsset, _tiers(lendingAsset, false), false);
        return (added == 0 || (l.priced && added <= l.roomAmount), l.roomAmount);
    }

    /// @notice Revert `LendingLimitReached` unless what a priced loan opened
    ///         from `offerId` adds to the principal owed in `lendingAsset`
    ///         fits under its lending limit now. The basket opening asks it
    ///         once; a single-collateral opening is asked by {openingFigures}.
    function requireLendingRoom(uint256 offerId, address lendingAsset, uint256 principal) external view {
        _requireLendingRoom(offerId, lendingAsset, principal, _tiers(lendingAsset, false));
    }

    /// @notice The figures loan `loanId` opens at, as {newLoanFigures} gives
    ///         them, after both limits have admitted what the loan adds: its
    ///         collateral to the pledged total (PRC-540, PRC-541) and its
    ///         principal to what is owed in the lent asset (PRC-663). What a
    ///         loan adds is its amount, less that of the loan it replaces in
    ///         the same transaction when that is in the same asset: a
    ///         refinance's target, or the live loan a lender-sale vehicle
    ///         sells.
    /// @dev    The one call loan opening makes, from the stamp in
    ///         `LoanFacet`, for liquid collateral only, before the loan's own
    ///         lien and principal are counted. Reverts `ExposureLimitReached`
    ///         or `LendingLimitReached` past a limit, and on an unreadable
    ///         price as the cap read does. Each asset's tier is read once and
    ///         serves its limit and the figures.
    function openingFigures(uint256 loanId) external view returns (LibLoanFigures.Figures memory f) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = LibLoanCollateral.asset(loan);
        Tiers memory t = _tiers(asset, false);
        // PRC-533 — only a priced loan (both assets recorded liquid) is
        // asked the limits; only such loans are counted in them.
        bool priced = LibVaipakam.loanPriced(loan);
        uint256 added = priced ? _added(s, loan.offerId, asset, LibLoanCollateral.amount(loan)) : 0;
        if (added != 0) {
            // #4399 (PRC-636) — a short total is read as at its limit.
            if (LibPledgeRecord.isShort(asset)) revert IVaipakamErrors.PledgeRecordShort(asset);
            Exposure memory e = _exposure(asset, t, true);
            if (added > e.roomAmount) {
                revert IVaipakamErrors.ExposureLimitReached(asset, e.roomAmount, added);
            }
        }
        address lendingAsset = loan.principalAsset;
        Tiers memory lt;
        if (priced) {
            lt = _tiers(lendingAsset, false);
            _requireLendingRoom(loan.offerId, lendingAsset, loan.principal, lt);
        }
        (, f) = _figures(asset, t, lendingAsset, lt.effective, true);
    }

    /// @notice Whether a loan opened now from `offerId` (0 = an offer not
    ///         yet stored), pledging `amount` of ERC-20 `asset`, would pass
    ///         the exposure limit at loan opening, by the rule
    ///         {openingFigures} applies: only a loan whose lending asset and
    ///         collateral both read liquid (a priced loan) is asked, and only
    ///         what the loan adds over the loan it replaces counts. The room
    ///         left is in the asset's units. The previews ask it, so they
    ///         report the refusal the opening would raise. Never reverts on a
    ///         missing price: unpriced liquid collateral reads as refused,
    ///         as the opening would refuse it. It does revert, as the
    ///         opening does, while either asset's price is distrusted
    ///         ({OracleFacet.checkLiquidity}): that is no answer yet. `short` (#4399, PRC-636) says
    ///         a refusal is the stop on a short pledged total
    ///         (`PledgeRecordShort`) rather than the limit.
    function previewOpeningExposure(uint256 offerId, address lendingAsset, address asset, uint256 amount)
        external
        view
        returns (bool admitted, uint256 roomAmount, bool short)
    {
        // PRC-533 — the loan would be priced only where both assets read
        // liquid; an unpriced loan's pledge is not counted and asks nothing.
        if (
            OracleFacet(address(this)).checkLiquidity(asset) != LibVaipakam.LiquidityStatus.Liquid
                || OracleFacet(address(this)).checkLiquidity(lendingAsset) != LibVaipakam.LiquidityStatus.Liquid
        ) {
            return (true, 0, false);
        }
        uint256 added = _added(LibVaipakam.storageSlot(), offerId, asset, amount);
        Exposure memory e = _exposure(asset, _tiers(asset, false), false);
        if (added == 0) return (true, e.roomAmount, false);
        if (e.short) return (false, 0, true);
        return (e.priced && added <= e.roomAmount, e.roomAmount, false);
    }

    /// @notice Revert `ExposureLimitReached` unless `amount` more of `asset`
    ///         fits under its exposure limit now (PRC-540). For a step that
    ///         re-pledges a loan's collateral after releasing the old pledge
    ///         in the same transaction (the obligation handover), which asks
    ///         only when the new pledge is the larger (PRC-541), and for the
    ///         collateral swap (#4191), which pledges the loan's collateral
    ///         in a new asset.
    /// @dev    Reverts on an unreadable price, as loan opening does.
    function requireExposureRoom(address asset, uint256 amount) external view {
        _requireExposureRoom(asset, amount);
    }

    /// @dev {requireExposureRoom}'s rule, shared with {requireHandoverAdmitted}.
    function _requireExposureRoom(address asset, uint256 amount) private view {
        if (amount == 0) return;
        if (LibPledgeRecord.isShort(asset)) revert IVaipakamErrors.PledgeRecordShort(asset);
        Exposure memory e = _exposure(asset, _tiers(asset, false), true);
        if (amount > e.roomAmount) revert IVaipakamErrors.ExposureLimitReached(asset, e.roomAmount, amount);
    }

    /// @notice #4399 (PRC-637) — count `asset`'s live collateral liens, in
    ///         steps of at most `maxLoans` loan ids, and set its pledged total
    ///         to the count when it finishes. Anyone may run it, at any time,
    ///         in a pause too. The first step starts a count; each next step
    ///         carries on from where the last stopped, and a lien change on a
    ///         loan the count has passed moves its running total in that same
    ///         step ({LibPledgeRecord}), so the finished count is the live
    ///         liens at the block it finishes (PRC-638). Only a finished count
    ///         sets the total; it ends a stop (PRC-636), and one made while the
    ///         total is not short starts none.
    /// @dev   Reads each loan id's collateral lien once: about three cold
    ///        storage reads a loan id. Governance's step
    ///        ({setPledgedAmount}) clears a running count.
    /// @return finished True when this step finished the count and set the
    ///         total.
    /// @return cursor   The next loan id the count will read (0 once
    ///         finished).
    function countPledged(address asset, uint256 maxLoans) external returns (bool finished, uint64 cursor) {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAddress();
        if (maxLoans == 0) revert IVaipakamErrors.ParameterOutOfRange("countPledgedMaxLoans", 0, 1, type(uint256).max);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.PledgeRecord storage r = s.pledgeRecord[asset];
        if (!r.counting) {
            r.counting = true;
            r.cursor = 1;
            r.running = 0;
        }
        uint256 last = s.nextLoanId;
        uint256 id = r.cursor;
        uint256 left = last >= id ? last - id + 1 : 0;
        uint256 stop = id + (left > maxLoans ? maxLoans : left);
        uint256 running = r.running;
        for (; id < stop; ++id) {
            running += _liveLien(s, id, asset);
        }
        if (id > last) {
            LibPledgeRecord.correct(asset, running, false);
            return (true, 0);
        }
        r.running = running;
        r.cursor = uint64(id);
        return (false, uint64(id));
    }

    /// @notice #4399 (PRC-637) — governance's correction of `asset`'s pledged
    ///         total, the fallback to the count: sets it to `amount`, which
    ///         must be at or above the total of the live collateral liens on
    ///         the asset now (PRC-638), and ends any stop and any running
    ///         count.
    /// @dev   Sums every loan id's lien in this one step, so its gas grows
    ///        with the number of loans ever opened (about three cold storage
    ///        reads a loan id); past what one block holds, the stepped count
    ///        is the route.
    function setPledgedAmount(address asset, uint256 amount) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (asset == address(0)) revert IVaipakamErrors.InvalidAddress();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 last = s.nextLoanId;
        uint256 liens;
        for (uint256 id = 1; id <= last; ++id) {
            liens += _liveLien(s, id, asset);
        }
        if (amount < liens) revert IVaipakamErrors.PledgeBelowLiens(asset, amount, liens);
        LibPledgeRecord.correct(asset, amount, true);
    }

    /// @notice #4399 — `asset`'s pledged total and its state: whether it is
    ///         short (new exposure stopped, PRC-636) and since when, and any
    ///         running count (its next loan id and the total counted so far).
    function getPledgeRecord(address asset)
        external
        view
        returns (uint256 pledged, LibVaipakam.PledgeRecord memory record)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.collateralPledged[asset], s.pledgeRecord[asset]);
    }

    /// @notice The platform thresholds in force (defaults where unset).
    function getConcentrationConfig()
        external
        view
        returns (uint16 cautionX100, uint16 highX100, uint16 lowestTierStepBps)
    {
        return _platform();
    }

    /// @notice The thresholds in force for `asset` (its own where tighter).
    function getAssetConcentrationThresholds(address asset)
        external
        view
        returns (uint16 cautionX100, uint16 highX100)
    {
        return _thresholds(asset);
    }

    /// @notice `asset`'s concentration now: the pledged amount and value, the
    ///         depth reference, the ratio, the level that applies, and the
    ///         loan-opening cap with whether the level lowers it. The tier and
    ///         the caps are the asset's own: a loan's also depend on the asset
    ///         it lends ({newLoanFigures}), which can only lower them.
    /// @dev    Never reverts on a missing price; it says the value is
    ///         unknown instead (`priced == false`).
    function getConcentration(address asset) external view returns (Concentration memory c) {
        (c,) = _figures(asset, _tiers(asset, false), address(0), 0, false);
    }

    /// @notice The figures a loan opening now against `collateralAsset` and
    ///         lending `lendingAsset` is held to: its cap, liquidation line
    ///         and health floor, its tier, and the collateral's concentration
    ///         level.
    /// @dev    The ONE rule. The tier is the lower of both assets' (PRC-662),
    ///         and the cap and the line also look at both assets' recorded
    ///         price swings (PRC-665, {LibLoanFigures.tiersOf}). With the tier
    ///         caps on: the lower of the asset's own ceiling and the tier's
    ///         cap. With them off: the asset's own ceiling, and the health
    ///         floor binds beside it. At the high level either is further held
    ///         to the next shallower tier's cap, or, for the shallowest tier
    ///         and for none, to the cap less the step (PRC-632). A loan with
    ///         no tier has the cap, floor and line of PRC-615. Reverts when
    ///         the price cannot be read, as the admission gate's own price
    ///         read does.
    function newLoanFigures(address collateralAsset, address lendingAsset)
        external
        view
        returns (LibLoanFigures.Figures memory f)
    {
        (, f) = _figures(
            collateralAsset,
            _tiers(collateralAsset, false),
            lendingAsset,
            LibLoanFigures.effectiveTier(lendingAsset),
            true
        );
    }

    /// @notice #4475 — the liquidation line and the liquidation discount a
    ///         loan lending `lendingAsset` against `collateralAsset` would
    ///         stamp at opening now, read by
    ///         the stamp's own rule ({LibCollateralStamp}). A borrower's bound
    ///         is set against these: the loan opens only if its stamp is at or
    ///         above the bound's line and at or below its discount. For a
    ///         liquid collateral only: collateral that is not liquid stamps
    ///         neither, and meets any bound.
    /// @return liquidationLtvBps The liquidation line it would stamp.
    /// @return liqDiscountBps    The discount it would stamp; 0 when the
    ///                           discounted route would be closed for it.
    function getOpeningStamp(address collateralAsset, address lendingAsset)
        external
        view
        returns (uint16 liquidationLtvBps, uint16 liqDiscountBps)
    {
        return _openingStamp(collateralAsset, lendingAsset);
    }

    /// @notice The loan's grace schedule gives the incoming borrower's term a
    ///         shorter grace (`loanGrace` seconds) than a loan opened now with
    ///         the same term would have (`graceNow` seconds).
    error HandoverShortensGrace(uint256 loanId, uint256 loanGrace, uint256 graceNow);

    /// @notice #4164 (PRC-540, PRC-541) / #4475 — the obligation handover's
    ///         admission of the borrower behind offer `offerId` onto loan
    ///         `loanId`. That borrower takes what the loan recorded at its
    ///         opening, so each recorded figure is held against what their
    ///         offer or a loan opened now would give them. Reverts:
    ///         `OpeningStampBelowBound` when the loan's recorded stamp is
    ///         outside the bound the offer carries;
    ///         {HandoverShortensGrace} when the loan's grace schedule gives
    ///         the offer's term a shorter grace than the schedule in force
    ///         now (their offer names no grace and they don't choose the
    ///         loan); then, on a priced loan whose new pledge is the larger,
    ///         `PledgeRecordShort` or `ExposureLimitReached` unless the whole
    ///         new pledge fits under the collateral's exposure limit (the
    ///         handover has already released the old lien).
    /// @dev    A view: it only refuses. `PrecloseFacet.transferObligationViaOffer`
    ///         asks it before it rewrites the loan's borrower and collateral.
    function requireHandoverAdmitted(uint256 loanId, uint256 offerId) external view {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.Offer storage offer = s.offers[offerId];
        LibCollateralStamp.requireInsideBound(
            loan, LibCollateralStamp.Bound(offer.minLiquidationLtvBps, offer.maxLiqDiscountBps)
        );
        uint256 loanGrace = LibGraceSchedule.period(offer.durationDays, loan.graceSchedule);
        uint256 graceNow = LibGraceSchedule.period(offer.durationDays, LibGraceSchedule.current());
        if (loanGrace < graceNow) revert HandoverShortensGrace(loanId, loanGrace, graceNow);
        uint256 pledge = LibLoanCollateral.amount(offer);
        if (LibVaipakam.loanPriced(loan) && pledge > LibLoanCollateral.amount(loan)) {
            _requireExposureRoom(LibLoanCollateral.asset(loan), pledge);
        }
    }

    /// @notice #4475 — whether loan creation would refuse a loan opened now
    ///         from stored offer `offerId` because the collateral's opening
    ///         stamp falls outside the bound the offer carries
    ///         ({LibCollateralStamp.OpeningStampBelowBound}). Only a borrower's
    ///         own offer carries a bound loan creation reads; a lender-sale
    ///         vehicle carries none, and collateral that is not liquid stamps
    ///         nothing, so both answer false. The accept, match and
    ///         standing-intent previews ask it, so a fill the bound would
    ///         refuse is reported before anything is signed.
    function openingStampOutsideBound(uint256 offerId) external view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Offer storage o = s.offers[offerId];
        if (o.offerType != LibVaipakam.OfferType.Borrower || s.saleOfferToLoanId[offerId] != 0) return false;
        return _outside(LibLoanCollateral.asset(o), o.lendingAsset, o.assetType, o.minLiquidationLtvBps, o.maxLiqDiscountBps);
    }

    /// @notice #4475 — the same check on a borrower's terms that are not
    ///         stored (a signed order the accept preview reads from its
    ///         values): whether a loan lending `lendingAsset`, an `assetType`
    ///         asset, against
    ///         `collateralAsset` would stamp outside (`minLine`,
    ///         `maxDiscount`). The caller decides that the terms are a
    ///         borrower's and not a sale vehicle's.
    function openingStampOutsideBoundOf(
        address collateralAsset,
        address lendingAsset,
        LibVaipakam.AssetType assetType,
        uint16 minLine,
        uint16 maxDiscount
    ) external view returns (bool) {
        return _outside(collateralAsset, lendingAsset, assetType, minLine, maxDiscount);
    }

    /// @notice #4475 — refuses, with {LibCollateralStamp.OpeningStampBelowBound}
    ///         and the figures on both sides, when a loan opened now lending
    ///         `lendingAsset` against `collateralAsset` (both ERC-20) would record a liquidation line
    ///         below `minLine` or a liquidation discount above `maxDiscount`.
    ///         Collateral that is not liquid records neither and meets any
    ///         bound.
    /// @dev    A view: it only refuses. `RateAuctionFacet` asks it at the
    ///         open, each bid and each improvement, before anything is held.
    function requireOpeningStampInside(
        address collateralAsset,
        address lendingAsset,
        uint16 minLine,
        uint16 maxDiscount
    ) external view {
        if (!_outside(collateralAsset, lendingAsset, LibVaipakam.AssetType.ERC20, minLine, maxDiscount)) return;
        (uint16 line, uint16 discount) = _openingStamp(collateralAsset, lendingAsset);
        revert LibCollateralStamp.OpeningStampBelowBound(line, minLine, discount, maxDiscount);
    }

    /// @dev #4475 — loan creation's own liquidity read for the collateral,
    ///      then the stamp's own rule against the bound.
    function _outside(
        address collateralAsset,
        address lendingAsset,
        LibVaipakam.AssetType assetType,
        uint16 minLine,
        uint16 maxDiscount
    ) private view returns (bool) {
        if (
            assetType != LibVaipakam.AssetType.ERC20
                || OracleFacet(address(this)).checkLiquidity(collateralAsset) != LibVaipakam.LiquidityStatus.Liquid
        ) return false;
        (uint16 line, uint16 discount) = _openingStamp(collateralAsset, lendingAsset);
        return line < minLine || discount > maxDiscount;
    }

    /// @dev #4475 — the stamp's own rule, read without writing.
    function _openingStamp(address collateralAsset, address lendingAsset)
        private
        view
        returns (uint16 liquidationLtvBps, uint16 liqDiscountBps)
    {
        LibLoanFigures.Figures memory f = _tierFigures(
            collateralAsset,
            LibLoanFigures.effectiveTier(collateralAsset),
            lendingAsset,
            LibLoanFigures.effectiveTier(lendingAsset)
        );
        liquidationLtvBps = f.lineBps;
        uint8 tier = LibCollateralStamp.liqDiscountTier(collateralAsset, f);
        if (tier != 0) liqDiscountBps = uint16(LibVaipakam.effectiveTierLiqDiscountBps(tier));
    }

    /// @notice The concentration level `loanId`'s collateral had when the
    ///         loan opened (`CONCENTRATION_NORMAL` / `_CAUTION` / `_HIGH`).
    ///         Caution or High makes the loan ineligible for the shortfall
    ///         reserve. Never changes after opening.
    function loanConcentrationAtInit(uint256 loanId) external view returns (uint8) {
        return LibVaipakam.storageSlot().loanConcentrationAtInit[loanId];
    }

    // ─── Internals ───────────────────────────────────────────────────────

    /// @dev The high level's cap (PRC-632): the next shallower tier's, or, for
    ///      the shallowest tier and for none, the cap less the step.
    function _loweredTierCapBps(uint8 tier) private view returns (uint256) {
        if (tier >= 2) return LibVaipakam.effectiveTierMaxInitLtvBps(tier - 1);
        return LibVaipakam.steppedDownCapBps(LibVaipakam.effectiveTierMaxInitLtvBps(tier));
    }

    /// @dev The part of a loan's figures that follows from the tiers alone:
    ///      its tier, line and health floor.
    function _tierFigures(address asset, uint8 tier, address lendingAsset, uint8 lendingTier)
        private
        view
        returns (LibLoanFigures.Figures memory f)
    {
        f.lendingTier = lendingTier;
        (f.tier, f.figureTier) = LibLoanFigures.tiersOf(asset, tier, lendingAsset, lendingTier);
        f.lineBps = uint16(LibVaipakam.cfgTierLiquidationLtvBps(f.figureTier));
        f.healthFloor = uint64(LibVaipakam.admissionHealthFactorFloor(f.tier));
    }

    /// @dev A loan's figures for a pair, with the collateral's concentration.
    ///      `lendingAsset` zero asks about the collateral alone.
    function _figures(address asset, Tiers memory t, address lendingAsset, uint8 lendingTier, bool strictPrice)
        private
        view
        returns (Concentration memory c, LibLoanFigures.Figures memory f)
    {
        f = _tierFigures(asset, t.effective, lendingAsset, lendingTier);
        c = _concentration(asset, t, f, strictPrice);
        f.capBps = uint16(c.capBps);
        f.level = c.level;
        f.loweredCapBinds = c.loweredCapBinds;
    }

    /// @dev `strictPrice`: revert on an unreadable price (the loan-opening
    ///      path) rather than report it unknown (the view).
    function _concentration(address asset, Tiers memory t, LibLoanFigures.Figures memory f, bool strictPrice)
        private
        view
        returns (Concentration memory c)
    {
        c.pledged = LibVaipakam.storageSlot().collateralPledged[asset];
        c.tier = f.tier;
        // The tier's probe size, numeraire with 6 decimals -> 1e18.
        // #4164 — the exposure limit's size, which does not lapse.
        c.depthRef = LibVaipakam.cfgTierSizePad(t.depth) * 1e12;
        (c.cautionX100, c.highX100) = _thresholds(asset);
        c.capBps = LibVaipakam.assetInitLtvCeilingBps(asset);
        if (LibVaipakam.cfgDepthTieredLtvEnabled()) {
            c.capBps = Math.min(c.capBps, LibVaipakam.effectiveTierMaxInitLtvBps(f.figureTier));
            c.regimeCapBps = c.capBps;
        } else {
            // The untiered regime enforces the asset's own ceiling and the HF
            // floor; the LTV that floor allows is the loan's liquidation line
            // over the floor. Reported, so a lowered cap above it is known
            // not to bind; never enforced here (the HF gate enforces it).
            c.regimeCapBps = Math.min(
                c.capBps,
                Math.mulDiv(f.lineBps, LibVaipakam.HF_SCALE, f.healthFloor)
            );
        }
        c.loweredCapBps = _loweredTierCapBps(f.figureTier);
        // #4399 (PRC-636) — a short total is no measure of the ratio: a loan
        // that adds nothing has the High response whatever it reads.
        c.short = LibPledgeRecord.isShort(asset);
        if (c.short) _high(c);
        if (c.pledged == 0) {
            c.priced = true;
            return c;
        }
        if (strictPrice) {
            c.pledgedValue = NumeraireValueFacet(address(this)).getNumeraireValue(asset, c.pledged, false);
            c.priced = true;
        } else {
            // A starved read reverts by name (#3504), never reads as unpriced.
            (bool ok, uint256 v) = LibNumeraireValueRead.tryValue(asset, c.pledged, false);
            if (!ok) return c;
            c.pledgedValue = v;
            c.priced = true;
        }
        c.ratioX100 = Math.mulDiv(c.pledgedValue, 100, c.depthRef);
        if (c.ratioX100 >= c.highX100) _high(c);
        else if (c.ratioX100 >= c.cautionX100 && !c.short) c.level = LibVaipakam.CONCENTRATION_CAUTION;
    }

    /// @dev The High response: the level, and the lowered cap where it is
    ///      below the regime's.
    function _high(Concentration memory c) private pure {
        c.level = LibVaipakam.CONCENTRATION_HIGH;
        if (c.loweredCapBps < c.regimeCapBps) {
            c.capBps = c.loweredCapBps;
            c.loweredCapBinds = true;
        }
    }

    /// @dev What a loan opened from `offerId` pledging `amount` of ERC-20
    ///      `asset` adds to the pledged total (PRC-541): `amount`, less the
    ///      collateral of the loan it replaces in the same transaction where
    ///      that is the same asset: the live loan a lender-sale vehicle sells,
    ///      or a refinance's target.
    function _added(LibVaipakam.Storage storage s, uint256 offerId, address asset, uint256 amount)
        private
        view
        returns (uint256)
    {
        uint256 replaced = s.saleOfferToLoanId[offerId];
        if (replaced == 0) replaced = s.offers[offerId].refinanceTargetLoanId;
        if (replaced == 0) return amount;
        LibVaipakam.Loan storage old = s.loans[replaced];
        // The replaced loan frees room only where its lien was counted.
        if (LibLoanCollateral.asset(old) != asset || !LibVaipakam.loanPriced(old)) return amount;
        return amount > LibLoanCollateral.amount(old) ? amount - LibLoanCollateral.amount(old) : 0;
    }

    /// @dev What a loan opened from `offerId` lending `principal` of
    ///      `lendingAsset` adds to the principal owed in it (PRC-663): the
    ///      principal, less what the loan it replaces still owes. A sale of a
    ///      loan adds nothing.
    function _addedPrincipal(LibVaipakam.Storage storage s, uint256 offerId, address lendingAsset, uint256 principal)
        private
        view
        returns (uint256)
    {
        if (s.saleOfferToLoanId[offerId] != 0) return 0;
        uint256 replaced = s.offers[offerId].refinanceTargetLoanId;
        if (replaced == 0) return principal;
        LibVaipakam.Loan storage old = s.loans[replaced];
        // The replaced loan frees room only where its principal was counted.
        if (old.principalAsset != lendingAsset || !LibVaipakam.loanPriced(old)) return principal;
        return principal > old.principal ? principal - old.principal : 0;
    }

    /// @dev {requireLendingRoom}'s rule, on the lent asset's tiers `t`.
    function _requireLendingRoom(uint256 offerId, address lendingAsset, uint256 principal, Tiers memory t)
        private
        view
    {
        uint256 added = _addedPrincipal(LibVaipakam.storageSlot(), offerId, lendingAsset, principal);
        if (added == 0) return;
        Lending memory l = _lending(lendingAsset, t, true);
        if (added > l.roomAmount) revert IVaipakamErrors.LendingLimitReached(lendingAsset, l.roomAmount, added);
    }

    /// @dev `asset`'s place under the lending limit, from its tiers `t`. The
    ///      limit is turned into the asset's units once, rounded down, and the
    ///      room is counted in units, as {_exposure} does.
    function _lending(address asset, Tiers memory t, bool strictPrice) private view returns (Lending memory l) {
        l.owed = LibVaipakam.storageSlot().pricedPrincipalOwed[asset];
        l.depthTier = t.depth;
        l.limitX100 = LibVaipakam.cfgLendingLimitX100();
        l.limitValue = Math.mulDiv(LibVaipakam.cfgTierSizePad(t.depth) * 1e12, l.limitX100, 100);
        (l.priced, l.limitAmount) = _amountForValue(asset, l.limitValue, strictPrice);
        if (l.limitAmount > l.owed) l.roomAmount = l.limitAmount - l.owed;
    }

    /// @dev A limit's value in `asset`'s units, rounded down. `strictPrice`
    ///      reverts on an unreadable price rather than report it unknown; a
    ///      starved read reverts by name either way (#3504).
    function _amountForValue(address asset, uint256 value, bool strictPrice)
        private
        view
        returns (bool priced, uint256 amount)
    {
        if (strictPrice) {
            return (true, NumeraireValueFacet(address(this)).getAmountForNumeraireValue(asset, value, false));
        }
        (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
            abi.encodeCall(NumeraireValueFacet.getAmountForNumeraireValue, (asset, value, false))
        );
        if (!ok || ret.length < 32) return (false, 0);
        return (true, abi.decode(ret, (uint256)));
    }

    /// @dev `asset`'s exposure now, from its tiers `t`. The limit is
    ///      turned into the asset's units once, rounded down, and the room
    ///      is counted in units, so the room it reports is exactly what a
    ///      step is admitted up to.
    function _exposure(address asset, Tiers memory t, bool strictPrice) private view returns (Exposure memory e) {
        e.pledged = LibVaipakam.storageSlot().collateralPledged[asset];
        // #4399 (PRC-636) — a short total reads as at its limit: no room.
        e.short = LibPledgeRecord.isShort(asset);
        e.measuredTier = t.measured;
        e.provenTier = t.proven;
        e.depthTier = t.depth;
        e.depthRef = LibVaipakam.cfgTierSizePad(e.depthTier) * 1e12;
        e.limitX100 = LibVaipakam.cfgExposureLimitX100();
        e.limitValue = Math.mulDiv(e.depthRef, e.limitX100, 100);
        bool limitPriced;
        (limitPriced, e.limitAmount) = _amountForValue(asset, e.limitValue, strictPrice);
        if (!limitPriced) return e;
        if (strictPrice) {
            if (e.pledged != 0) {
                e.pledgedValue = NumeraireValueFacet(address(this)).getNumeraireValue(asset, e.pledged, false);
            }
        } else {
            if (e.pledged != 0) {
                bool ok;
                (ok, e.pledgedValue) = LibNumeraireValueRead.tryValue(asset, e.pledged, false);
                if (!ok) return e;
            }
        }
        e.priced = true;
        if (e.short) return e;
        e.roomValue = e.limitValue > e.pledgedValue ? e.limitValue - e.pledgedValue : 0;
        e.roomAmount = e.limitAmount > e.pledged ? e.limitAmount - e.pledged : 0;
    }

    /// @dev The ERC-20 `asset` amount loan `id`'s live collateral lien holds
    ///      (PRC-630), or 0. #4537 part B — a basket loan's lien holds each
    ///      leg in its own asset, so its leg in `asset` counts.
    function _liveLien(LibVaipakam.Storage storage s, uint256 id, address asset) private view returns (uint256) {
        if (s.loanBasketLien[id].user != address(0)) {
            if (!LibVaipakam.loanPriced(s.loans[id])) return 0;
            return LibEncumbrance.basketLienOf(id, asset);
        }
        LibVaipakam.Encumbrance storage l = s.loanCollateralLien[id];
        // PRC-637 counts the liens PRC-630 names: a priced loan's ERC-20 lien.
        if (l.released || l.asset != asset || l.assetType != LibVaipakam.AssetType.ERC20) return 0;
        if (!LibVaipakam.loanPriced(s.loans[id])) return 0;
        return l.amount;
    }

    /// @dev An asset's tiers as the limit and the cap read them now.
    struct Tiers {
        uint8 effective; // the measured tier under the confidence cap (caps read it)
        uint8 proven; // the proven confidence tier, which does not lapse
        uint8 depth; // min(measured, proven): what the limit and the ratio size from (PRC-540)
        uint8 measured; // the live measured tier (PRC-520); read only where needed
    }

    /// @dev `asset`'s tiers. The effective tier is the oracle's own read
    ///      ({OracleFacet.getEffectiveLiquidityTier}), and the proven tier is
    ///      stored. Where the proven tier is no higher than the effective one
    ///      it is also no higher than the measured one, so it IS the depth
    ///      tier and the pools are not probed a second time; only above it
    ///      is the measured tier read (`reportMeasured` reads it anyway, for
    ///      the view that reports it). 0 throughout for no asset.
    function _tiers(address asset, bool reportMeasured) private view returns (Tiers memory t) {
        if (asset == address(0)) return t;
        t.effective = OracleFacet(address(this)).getEffectiveLiquidityTier(asset);
        t.proven = LibConfidenceTier.provenNow(asset); // PRC-542
        if (t.proven <= t.effective && !reportMeasured) {
            t.depth = t.proven;
            t.measured = t.effective; // at least this; not reported
            return t;
        }
        t.measured = OracleFacet(address(this)).getLiquidityTier(asset);
        t.depth = t.measured < t.proven ? t.measured : t.proven;
    }

    function _platform() private view returns (uint16 c, uint16 h, uint16 step) {
        LibVaipakam.ConcentrationConfig storage p = LibVaipakam.storageSlot().concentrationCfg;
        c = p.cautionMultipleX100 == 0 ? LibVaipakam.CONCENTRATION_CAUTION_X100_DEFAULT : p.cautionMultipleX100;
        h = p.highMultipleX100 == 0 ? LibVaipakam.CONCENTRATION_HIGH_X100_DEFAULT : p.highMultipleX100;
        step = LibVaipakam.cfgConcentrationStepBps();
    }

    /// @dev The lower of the asset's own and the platform's thresholds.
    function _thresholds(address asset) private view returns (uint16 c, uint16 h) {
        (c, h,) = _platform();
        LibVaipakam.ConcentrationConfig storage a = LibVaipakam.storageSlot().concentrationAssetCfg[asset];
        if (a.cautionMultipleX100 != 0 && a.cautionMultipleX100 < c) c = a.cautionMultipleX100;
        if (a.highMultipleX100 != 0 && a.highMultipleX100 < h) h = a.highMultipleX100;
    }

    function _inRange(bytes32 name, uint256 v, uint256 lo, uint256 hi) private pure {
        if (v < lo || v > hi) revert IVaipakamErrors.ParameterOutOfRange(name, v, lo, hi);
    }
}
