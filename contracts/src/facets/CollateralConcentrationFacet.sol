// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibConfidenceTier} from "../libraries/LibConfidenceTier.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {OracleFacet} from "./OracleFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {LibNumeraireValueRead} from "../libraries/LibNumeraireValueRead.sol";
import {LibCollateralStamp} from "../libraries/LibCollateralStamp.sol";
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
 *         when a loan opens, and never refuse one:
 *           - at or above Caution (default 5x): the app warns, and the loan
 *             is recorded as not eligible for the shortfall reserve;
 *           - at or above High (default 10x): the loan-opening LTV cap is the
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
 * @dev    The ONE host of the concentration rule. Every loan-opening path
 *         and every preview reads its LTV cap through {newLoanInitLtvCapBps}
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
    /// @param tier         The asset's effective liquidity tier (its caps).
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
    ///                     loan to (0 for a tier-0 asset, which is not
    ///                     lowered).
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
    /// @dev    Bounds: Caution 2x..20x, High above Caution up to 50x, the
    ///         lowest-tier step 5..25 percentage points.
    function setConcentrationConfig(uint16 cautionX100, uint16 highX100, uint16 lowestTierStepBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        s.concentrationCfg = LibVaipakam.ConcentrationConfig(cautionX100, highX100, lowestTierStepBps);
        (uint16 c, uint16 h, uint16 step) = _platform();
        _inRange("concentrationCaution", c, LibVaipakam.CONCENTRATION_CAUTION_X100_MIN, LibVaipakam.CONCENTRATION_CAUTION_X100_MAX);
        _inRange("concentrationHigh", h, uint256(c) + 1, LibVaipakam.CONCENTRATION_HIGH_X100_MAX);
        // #4164 — High stays below the exposure limit (PRM-079).
        if (h >= _limitX100()) {
            revert IVaipakamErrors.ParameterOutOfRange("concentrationHigh", h, uint256(c) + 1, uint256(_limitX100()) - 1);
        }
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
    ///         of the depth size. Zero restores the default (20x).
    /// @dev    Must sit above the platform High threshold and at most 100x.
    function setExposureLimit(uint16 limitX100) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().exposureLimitX100 = limitX100;
        (, uint16 h,) = _platform();
        uint16 v = _limitX100();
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

    /// @notice The loan-opening cap for loan `loanId`'s collateral, as
    ///         {newLoanInitLtvCapBps} gives it, after the exposure limit has
    ///         admitted what the loan adds to the pledged total (PRC-540,
    ///         PRC-541). What a loan adds is its collateral, less the
    ///         collateral of the loan it replaces in the same transaction
    ///         when that is in the same asset: a refinance's target, or the
    ///         live loan a lender-sale vehicle sells.
    /// @dev    The one call loan opening makes, from the stamp in
    ///         `LoanFacet`, for liquid collateral only. Reverts
    ///         `ExposureLimitReached` past the limit, and on an unreadable
    ///         price as the cap read does.
    function openingCap(uint256 loanId)
        external
        view
        returns (uint256 capBps, uint8 tier, uint8 level, bool loweredCapBinds)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = LibLoanCollateral.asset(loan);
        // One tier read serves both the limit and the cap.
        Tiers memory t = _tiers(asset, false);
        // PRC-533 — only a priced loan (both assets recorded liquid) is
        // asked the limit; its lien is the only kind the total counts.
        uint256 added = LibVaipakam.loanPriced(loan)
            ? _added(s, loan.offerId, asset, LibLoanCollateral.amount(loan))
            : 0;
        if (added != 0) {
            // #4399 (PRC-636) — a short total is read as at its limit.
            if (LibPledgeRecord.isShort(asset)) revert IVaipakamErrors.PledgeRecordShort(asset);
            Exposure memory e = _exposure(asset, t, true);
            if (added > e.roomAmount) {
                revert IVaipakamErrors.ExposureLimitReached(asset, e.roomAmount, added);
            }
        }
        Concentration memory c = _concentration(asset, t, true);
        return (c.capBps, c.tier, c.level, c.loweredCapBinds);
    }

    /// @notice Whether a loan opened now from `offerId` (0 = an offer not
    ///         yet stored), pledging `amount` of ERC-20 `asset`, would pass
    ///         the exposure limit at loan opening, by the rule
    ///         {openingCap} applies: only a loan whose lending asset and
    ///         collateral both read liquid (a priced loan) is asked, and only
    ///         what the loan adds over the loan it replaces counts. The room
    ///         left is in the asset's units. The previews ask it, so they
    ///         report the refusal the opening would raise. Never reverts on a
    ///         missing price: unpriced liquid collateral reads as refused,
    ///         as the opening would refuse it. `short` (#4399, PRC-636) says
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
    ///         loan-opening cap with whether the level lowers it.
    /// @dev    Never reverts on a missing price; it says the value is
    ///         unknown instead (`priced == false`).
    function getConcentration(address asset) external view returns (Concentration memory c) {
        return _concentration(asset, _tiers(asset, false), false);
    }

    /// @notice The LTV cap a loan opening now against `collateralAsset` is
    ///         held to, with the collateral's effective tier and its
    ///         concentration level.
    /// @dev    The ONE loan-opening cap rule. Depth-tiered regime: min(the
    ///         asset's own ceiling, its tier's cap). Untiered regime: the
    ///         asset's own ceiling (the HF floor binds beside it). At the High
    ///         level, either regime is further held to the lowered tier cap:
    ///         tier N-1's cap for tiers 2-3, tier 1's cap less the step for
    ///         tier 1 (a tier-0 collateral caps at 0 in the tiered regime and
    ///         is not lowered further). Reverts when the price cannot be read,
    ///         as the admission gate's own price read does.
    function newLoanInitLtvCapBps(address collateralAsset)
        external
        view
        returns (uint256 capBps, uint8 tier, uint8 level, bool loweredCapBinds)
    {
        Concentration memory c = _concentration(collateralAsset, _tiers(collateralAsset, false), true);
        return (c.capBps, c.tier, c.level, c.loweredCapBinds);
    }

    /// @notice #4475 — the liquidation line and the liquidation discount a
    ///         loan on `collateralAsset` would stamp at opening now, read by
    ///         the stamp's own rule ({LibCollateralStamp}). A borrower's bound
    ///         is set against these: the loan opens only if its stamp is at or
    ///         above the bound's line and at or below its discount. For a
    ///         liquid collateral only: collateral that is not liquid stamps
    ///         neither, and meets any bound.
    /// @return liquidationLtvBps The liquidation line it would stamp.
    /// @return liqDiscountBps    The discount it would stamp; 0 when the
    ///                           discounted route would be closed for it.
    function getOpeningStamp(address collateralAsset)
        external
        view
        returns (uint16 liquidationLtvBps, uint16 liqDiscountBps)
    {
        return _openingStamp(collateralAsset);
    }

    /// @notice #4164 (PRC-540, PRC-541) / #4475 — the obligation handover's
    ///         admission of an incoming borrower onto loan `loanId`, pledging
    ///         `collateralAmount` under the bound (`minLine`, `maxDiscount`)
    ///         their offer carries. Reverts `OpeningStampBelowBound` when the
    ///         loan's recorded stamp is outside that bound (the handover
    ///         stamps nothing, so the incoming borrower takes the stamp the
    ///         loan records), then, on a priced loan whose new pledge is the
    ///         larger, `PledgeRecordShort` or `ExposureLimitReached` unless
    ///         the whole new pledge fits under the collateral's exposure
    ///         limit (the handover has already released the old lien).
    /// @dev    A view: it only refuses. `PrecloseFacet.transferObligationViaOffer`
    ///         asks it before it rewrites the loan's borrower and collateral.
    function requireHandoverAdmitted(uint256 loanId, uint256 collateralAmount, uint16 minLine, uint16 maxDiscount)
        external
        view
    {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibCollateralStamp.requireInsideBound(loan, LibCollateralStamp.Bound(minLine, maxDiscount));
        if (LibVaipakam.loanPriced(loan) && collateralAmount > LibLoanCollateral.amount(loan)) {
            _requireExposureRoom(LibLoanCollateral.asset(loan), collateralAmount);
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
        return _outside(LibLoanCollateral.asset(o), o.assetType, o.minLiquidationLtvBps, o.maxLiqDiscountBps);
    }

    /// @notice #4475 — the same check on a borrower's terms that are not
    ///         stored (a signed order the accept preview reads from its
    ///         values): whether a loan lending an `assetType` asset against
    ///         `collateralAsset` would stamp outside (`minLine`,
    ///         `maxDiscount`). The caller decides that the terms are a
    ///         borrower's and not a sale vehicle's.
    function openingStampOutsideBoundOf(
        address collateralAsset,
        LibVaipakam.AssetType assetType,
        uint16 minLine,
        uint16 maxDiscount
    ) external view returns (bool) {
        return _outside(collateralAsset, assetType, minLine, maxDiscount);
    }

    /// @notice #4475 — refuses, with {LibCollateralStamp.OpeningStampBelowBound}
    ///         and the figures on both sides, when a loan opened now against
    ///         `collateralAsset` (an ERC-20) would record a liquidation line
    ///         below `minLine` or a liquidation discount above `maxDiscount`.
    ///         Collateral that is not liquid records neither and meets any
    ///         bound.
    /// @dev    A view: it only refuses. `RateAuctionFacet` asks it at the
    ///         open, each bid and each improvement, before anything is held.
    function requireOpeningStampInside(address collateralAsset, uint16 minLine, uint16 maxDiscount) external view {
        if (!_outside(collateralAsset, LibVaipakam.AssetType.ERC20, minLine, maxDiscount)) return;
        (uint16 line, uint16 discount) = _openingStamp(collateralAsset);
        revert LibCollateralStamp.OpeningStampBelowBound(line, minLine, discount, maxDiscount);
    }

    /// @dev #4475 — loan creation's own liquidity read for the collateral,
    ///      then the stamp's own rule against the bound.
    function _outside(address collateralAsset, LibVaipakam.AssetType assetType, uint16 minLine, uint16 maxDiscount)
        private
        view
        returns (bool)
    {
        if (
            assetType != LibVaipakam.AssetType.ERC20
                || OracleFacet(address(this)).checkLiquidity(collateralAsset) != LibVaipakam.LiquidityStatus.Liquid
        ) return false;
        (uint16 line, uint16 discount) = _openingStamp(collateralAsset);
        return line < minLine || discount > maxDiscount;
    }

    /// @dev #4475 — the stamp's own rule, read without writing.
    function _openingStamp(address collateralAsset)
        private
        view
        returns (uint16 liquidationLtvBps, uint16 liqDiscountBps)
    {
        liquidationLtvBps = LibCollateralStamp.liquidationLtvBps(collateralAsset);
        uint8 tier = LibCollateralStamp.liqDiscountTier(collateralAsset);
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

    /// @dev The High-level cap: one tier lower, or the lowest tier less the
    ///      step.
    function _loweredTierCapBps(uint8 tier) private view returns (uint256) {
        if (tier >= 2) return LibVaipakam.effectiveTierMaxInitLtvBps(tier - 1);
        (,, uint16 step) = _platform();
        uint256 lowest = LibVaipakam.effectiveTierMaxInitLtvBps(1);
        return lowest > step ? lowest - step : 0;
    }

    /// @dev `strictPrice`: revert on an unreadable price (the loan-opening
    ///      path) rather than report it unknown (the view).
    function _concentration(address asset, Tiers memory t, bool strictPrice)
        private
        view
        returns (Concentration memory c)
    {
        c.pledged = LibVaipakam.storageSlot().collateralPledged[asset];
        c.tier = t.effective;
        // The tier's probe size, numeraire with 6 decimals -> 1e18.
        // #4164 — the exposure limit's size, which does not lapse.
        c.depthRef = LibVaipakam.cfgTierSizePad(t.depth) * 1e12;
        (c.cautionX100, c.highX100) = _thresholds(asset);
        c.capBps = LibVaipakam.assetInitLtvCeilingBps(asset);
        if (LibVaipakam.cfgDepthTieredLtvEnabled()) {
            c.capBps = Math.min(c.capBps, LibVaipakam.effectiveTierMaxInitLtvBps(c.tier));
            c.regimeCapBps = c.capBps;
        } else {
            // The untiered regime enforces the asset's own ceiling and the HF
            // floor; the LTV that floor allows is the tier's liquidation LTV
            // over the floor. Reported, so a lowered cap above it is known
            // not to bind; never enforced here (the HF gate enforces it).
            c.regimeCapBps = Math.min(
                c.capBps,
                Math.mulDiv(
                    LibVaipakam.cfgTierLiquidationLtvBps(c.tier),
                    LibVaipakam.HF_SCALE,
                    LibVaipakam.minHealthFactor()
                )
            );
        }
        if (c.tier != 0) c.loweredCapBps = _loweredTierCapBps(c.tier);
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
        if (c.tier != 0 && c.loweredCapBps < c.regimeCapBps) {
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
        e.limitX100 = _limitX100();
        e.limitValue = Math.mulDiv(e.depthRef, e.limitX100, 100);
        if (strictPrice) {
            e.limitAmount = NumeraireValueFacet(address(this)).getAmountForNumeraireValue(asset, e.limitValue, false);
            if (e.pledged != 0) {
                e.pledgedValue = NumeraireValueFacet(address(this)).getNumeraireValue(asset, e.pledged, false);
            }
        } else {
            // A starved read reverts by name (#3504), never reads as unpriced.
            (bool ok, bytes memory ret) = LibPriceRead.trySelfRead(
                abi.encodeCall(NumeraireValueFacet.getAmountForNumeraireValue, (asset, e.limitValue, false))
            );
            if (!ok || ret.length < 32) return e;
            e.limitAmount = abi.decode(ret, (uint256));
            if (e.pledged != 0) {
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

    function _limitX100() private view returns (uint16 v) {
        v = LibVaipakam.storageSlot().exposureLimitX100;
        if (v == 0) v = LibVaipakam.EXPOSURE_LIMIT_X100_DEFAULT;
    }

    function _platform() private view returns (uint16 c, uint16 h, uint16 step) {
        LibVaipakam.ConcentrationConfig storage p = LibVaipakam.storageSlot().concentrationCfg;
        c = p.cautionMultipleX100 == 0 ? LibVaipakam.CONCENTRATION_CAUTION_X100_DEFAULT : p.cautionMultipleX100;
        h = p.highMultipleX100 == 0 ? LibVaipakam.CONCENTRATION_HIGH_X100_DEFAULT : p.highMultipleX100;
        step = p.lowestTierStepBps == 0 ? LibVaipakam.CONCENTRATION_STEP_BPS_DEFAULT : p.lowestTierStepBps;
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
