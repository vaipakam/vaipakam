// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibLiquidationForm} from "../libraries/LibLiquidationForm.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibForcedSalePlan} from "../libraries/LibForcedSalePlan.sol";
import {LibSaleSizing} from "../libraries/LibSaleSizing.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibFallbackGate} from "../libraries/LibFallbackGate.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibLoanFees} from "../libraries/LibLoanFees.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibLenderYieldFeeHost} from "../libraries/LibLenderYieldFeeHost.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibPositionNFT} from "../libraries/LibPositionNFT.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ILiquidationForm} from "../interfaces/ILiquidationForm.sol";
import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {SaleFloorFacet} from "./SaleFloorFacet.sol";
import {NumeraireValueFacet} from "./NumeraireValueFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/**
 * @title  LiquidationFormFacet
 * @author Vaipakam Developer Team
 * @notice The one decision of what a liquidation does to a loan, and the one
 *         booking of the form that leaves the loan open.
 *
 *         A loan just below its line is brought back, not closed: while its
 *         health is at or above its closing line and below 1, and its grace
 *         period has not ended, a liquidation sells only what brings its
 *         health back to its target. The whole loan is closed when its health
 *         is below the closing line, when it owes a very small amount, when a
 *         part sale cannot bring it back or could leave a very small amount,
 *         or when its grace period has ended. An open loan keeps the closing
 *         line and the target recorded when it opened.
 *
 *         {liquidationForm} is asked before anything is sold, by every
 *         liquidation route, for one collateral asset and for a basket, and by
 *         every preview. After a part sale {bookPartSale} reads the health
 *         again and undoes the step if it is below the target, so a loan is
 *         never left smaller and still below its line.
 * @dev    Part of the Diamond Standard (EIP-2535). The decision reads each
 *         price through the guarded readers and lets their refusal through, so
 *         a price that is not vouched for never becomes a close.
 *         {bookPartSale} is a self-call and takes no guard of its own: its
 *         caller holds the Diamond's.
 */
contract LiquidationFormFacet is ILiquidationForm, IVaipakamErrors {
    /// @notice What a part sale hands the booking.
    /// @param loanId     The loan. Its collateral record is already lowered by
    ///                   what was sold.
    /// @param slice      The part of the debt the sale was sized to pay.
    /// @param need       The slice with its charges.
    /// @param proceeds   What the sale raised, in the lending asset, on the
    ///                   Diamond.
    /// @param rewardBps  The caller's reward rate this sale earned.
    /// @param keeper     Who sent the step and is paid the reward.
    /// @param sold       One collateral asset: what was sold. Zero for a
    ///                   basket, whose legs state their own sales.
    /// @param pledged    One collateral asset: what was pledged before.
    struct PartSale {
        uint256 loanId;
        uint256 slice;
        uint256 need;
        uint256 proceeds;
        uint256 rewardBps;
        address keeper;
        uint256 sold;
        uint256 pledged;
    }

    /// @notice How a part sale's proceeds were paid out.
    /// @param principalRepaid  Principal retired.
    /// @param interestPaid     Interest paid (the late fee apart).
    /// @param lateFee          Late fee paid on the principal retired.
    /// @param lenderPaid       What the lender side was paid.
    /// @param treasuryCut      The treasury's share of interest and late fee.
    /// @param handlingFee      The treasury's handling fee.
    /// @param treasuryReceived What reached the treasury of the two.
    /// @param keeperBonus      The caller's reward.
    /// @param healthAfter      The loan's health after (1e18).
    struct PartSaleOutcome {
        uint256 principalRepaid;
        uint256 interestPaid;
        uint256 lateFee;
        uint256 lenderPaid;
        uint256 treasuryCut;
        uint256 handlingFee;
        uint256 treasuryReceived;
        uint256 keeperBonus;
        uint256 healthAfter;
    }

    /// @notice A part sale settled and left loan `loanId` open: the whole
    ///         division of what it raised, for one collateral asset and for a
    ///         basket alike. `proceeds` equals the principal, interest, late
    ///         fee, handling fee and reward together; `lenderPaid` and
    ///         `treasuryCut` divide the first three.
    /// @custom:event-category informational/settlement
    event PartSaleSettled(
        uint256 indexed loanId,
        address indexed keeper,
        uint256 slice,
        uint256 need,
        uint256 proceeds,
        uint256 principalRepaid,
        uint256 interestPaid,
        uint256 lateFee,
        uint256 lenderPaid,
        uint256 treasuryCut,
        uint256 handlingFee,
        uint256 treasuryReceived,
        uint256 keeperBonus,
        uint256 healthAfter
    );

    /// @notice The late fee a partial repayment paid. Byte-identical to
    ///         `RepayFacet`'s, so one topic covers every route.
    /// @custom:event-category informational/settlement
    event PartialRepayLateFee(uint256 indexed loanId, uint256 principalRetired, uint256 lateFee, uint256 lateFeeFrom);

    /// @notice After the part sale loan `loanId`'s health would be
    ///         `healthAfter`, below its target. Nothing moved.
    error PartSaleBelowTarget(uint256 loanId, uint256 healthAfter, uint256 target);

    /// @notice What the part sale raised does not pay the interest due with
    ///         its charges, or would retire the whole principal. Nothing moved.
    error PartSaleNotBookable(uint256 loanId, uint256 proceeds, uint256 interestDue, uint256 principal);

    // ─── The decision ────────────────────────────────────────────────────

    /// @inheritdoc ILiquidationForm
    function liquidationForm(uint256 loanId) external view returns (Verdict memory v) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active || loan.assetType != LibVaipakam.AssetType.ERC20) return v;
        (v.closingLine, v.target) = _figures(loanId);
        v.debt = LibEntitlement.currentBorrowBalance(loan);
        v.healthFactor = _health(loan);
        // Past its grace period a loan ends whatever its health is.
        if (LibLoanClock.pastGrace(loan)) return _close(v, Why.GraceEnded);
        if (v.healthFactor >= LibVaipakam.HF_SCALE) return v;
        if (v.healthFactor < v.closingLine) return _close(v, Why.BelowClosingLine);
        if (_isVerySmall(loan.principalAsset, v.debt)) return _close(v, Why.VerySmallDebt);

        uint256 slice = _sliceToTarget(loan, v);
        if (slice == 0 || slice >= v.debt) return _close(v, Why.PartSaleFallsShort);
        if (_couldLeaveVerySmall(loan, slice)) return _close(v, Why.LeavesVerySmallDebt);
        v.form = Form.BringBack;
        v.why = Why.PartSale;
        v.slice = slice;
    }

    /// @dev The verdict `v` as a close, for `why`.
    function _close(Verdict memory v, Why why) private pure returns (Verdict memory) {
        v.form = Form.Close;
        v.why = why;
        return v;
    }

    /// @dev Loan `loanId`'s closing line and target (1e18), as recorded when
    ///      it opened. A loan with no record reads the settings now.
    function _figures(uint256 loanId) private view returns (uint256 closingLine, uint256 target) {
        LibVaipakam.LoanOpeningRecord storage r = LibVaipakam.storageSlot().loanOpeningRecord[loanId];
        closingLine = r.closingLineBps;
        target = r.closingTargetBps;
        if (closingLine == 0) closingLine = LibVaipakam.cfgClosingLineBps();
        if (target == 0) target = LibVaipakam.cfgClosingTargetBps();
        closingLine *= LibLiquidationForm.HF_BP;
        target *= LibLiquidationForm.HF_BP;
    }

    /// @dev `loan`'s health now, by the one read for its kind of collateral.
    function _health(LibVaipakam.Loan storage loan) private view returns (uint256 hf) {
        if (!LibLoanCollateral.isBasket(loan)) return RiskFacet(address(this)).calculateHealthFactor(loan.id);
        (hf,,) = IBasketHealth(address(this)).basketHealthFactor(loan.id);
    }

    /// @dev Whether `debt` of `asset` is worth less than the very small amount.
    function _isVerySmall(address asset, uint256 debt) private view returns (bool) {
        return NumeraireValueFacet(address(this)).getNumeraireValue(asset, debt, false) < LibVaipakam.cfgVerySmallDebt();
    }

    /// @dev Whether a part sale of `slice`, at the most its accepted range
    ///      admits and at the guarded price, could retire the whole principal
    ///      or leave a very small debt. The range reaches the need plus the
    ///      quote margin, judged at the floor; at the guarded price that is
    ///      more by the largest loss a floor allows.
    function _couldLeaveVerySmall(LibVaipakam.Loan storage loan, uint256 slice) private view returns (bool) {
        uint256 most = Math.mulDiv(
            LibLiquidationForm.needFor(loan, slice),
            LibVaipakam.BASIS_POINTS + LibForcedSalePlan.QUOTE_MARGIN_BPS,
            LibVaipakam.BASIS_POINTS - LibVaipakam.cfgMaxLiquidationSlippageBps(),
            Math.Rounding.Ceil
        );
        LibLiquidationForm.Division memory d =
            LibLiquidationForm.divide(loan, LibBasketSale.interestDue(loan), most, LibLoanFees.rewardBps(loan, 1, 1));
        return d.debtAfter == 0 || _isVerySmall(loan.principalAsset, d.debtAfter);
    }

    /// @dev The least part of the debt whose repayment brings `loan`'s health
    ///      to its target, with every asset sold at its own floor and the
    ///      largest charges taken, in the order a sale takes the assets. Zero
    ///      when no part sale does.
    ///
    ///      With debt `D`, health `h`, target `T`, charges `c`, and for asset
    ///      `i` its line `L` and floor loss `f`: selling worth `V` of it pays
    ///      `V(1 - f)/(1 + c)` of the debt and takes `L * V` out of the
    ///      health's collateral side, so each unit sold closes
    ///      `T(1 - f)/(1 + c) - L` of the gap `(T - h)D`. An asset that closes
    ///      none of it ends the search: selling it would lower the health.
    ///      Sized one basis point above the target, for the rounding of the
    ///      sale and of the health read after it.
    function _sliceToTarget(LibVaipakam.Loan storage loan, Verdict memory v) private view returns (uint256) {
        Search memory q;
        q.target = v.target + LibLiquidationForm.HF_BP;
        q.gap = Math.mulDiv(v.debt, q.target - v.healthFactor, 1, Math.Rounding.Ceil);
        q.debt = v.debt;
        q.charged = LibVaipakam.BASIS_POINTS + LibLoanFees.rewardCapBps(loan) + loan.liquidationHandlingFeeBps
            + LibVaipakam.loanLateFeeBpsAt(loan, block.timestamp);
        q.legs = LibLoanCollateral.legs(loan);
        q.basket = LibLoanCollateral.isBasket(loan);
        q.amounts = LibBasketSale.amountsOf(q.legs);
        (uint8[] memory ord, uint8 unpriced) = _order(loan, q.legs, q.basket);
        for (uint256 k; k < ord.length && q.gap != 0; ++k) {
            uint256 i = ord[k];
            // An asset with no price can be neither valued nor sold.
            if (q.amounts[i] == 0 || (unpriced >> i) & 1 == 1) continue;
            if (!_sellAsset(loan, q, i)) return 0;
        }
        if (q.gap != 0) return 0;
        // The interest due is paid before any principal, so a part sale pays
        // at least that.
        return Math.max(q.slice, LibBasketSale.interestDue(loan));
    }

    /// @dev Where {_sliceToTarget}'s search stands: `gap` is what is still to
    ///      be closed and `slice` the debt repaid so far.
    struct Search {
        LibVaipakam.BasketLeg[] legs;
        uint256[] amounts;
        uint256 target;
        uint256 charged;
        uint256 debt;
        uint256 gap;
        uint256 slice;
        bool basket;
    }

    /// @dev Take from asset `i` what the search `q` still needs of it. False
    ///      when selling it would not raise the health.
    function _sellAsset(LibVaipakam.Loan storage loan, Search memory q, uint256 i) private view returns (bool) {
        (uint256 keptBps, uint256 lineBps) = _legFigures(loan, i, q.amounts, q.debt, q.basket);
        uint256 gained = Math.mulDiv(q.target, keptBps, q.charged);
        uint256 lost = lineBps * LibLiquidationForm.HF_BP;
        if (gained <= lost) return false;
        uint256 worth = LibSaleSizing.floorAtRate(
            LibFallback.oracleRate(address(this), q.legs[i].asset, loan.principalAsset), q.amounts[i], 0
        );
        uint256 sold = Math.ceilDiv(q.gap, gained - lost);
        if (sold < worth) {
            q.gap = 0;
        } else {
            sold = worth;
            q.gap = Math.saturatingSub(q.gap, sold * (gained - lost));
        }
        q.slice += Math.mulDiv(sold, keptBps, q.charged, Math.Rounding.Ceil);
        return true;
    }

    /// @dev The order a sale takes the assets in, and the bitmap of those with
    ///      no price. One collateral asset is its own order.
    function _order(LibVaipakam.Loan storage loan, LibVaipakam.BasketLeg[] memory legs, bool basket)
        private
        view
        returns (uint8[] memory ord, uint8 unpriced)
    {
        if (basket) (ord,, unpriced) = LibBasketSale.order(legs, loan.id);
        else ord = new uint8[](legs.length);
    }

    /// @dev Asset `i`'s share of the guarded price a sale must keep, and its
    ///      liquidation line as recorded, both in basis points.
    function _legFigures(
        LibVaipakam.Loan storage loan,
        uint256 i,
        uint256[] memory amounts,
        uint256 debt,
        bool basket
    ) private view returns (uint256 keptBps, uint256 lineBps) {
        SaleFloorFacet floors = SaleFloorFacet(address(this));
        if (basket) {
            keptBps = floors.basketLegFloorBps(loan.id, i, amounts, debt).bps;
            lineBps = LibVaipakam.storageSlot().loanBasketLegStamps[loan.id][i].liquidationLineBps;
        } else {
            keptBps = floors.saleFloorBps(loan.id, debt).bps;
            lineBps = loan.liquidationLtvBpsAtInit;
        }
        keptBps = LibVaipakam.BASIS_POINTS - keptBps;
    }

    // ─── The booking (Diamond-internal) ──────────────────────────────────

    /**
     * @notice Book one part sale of loan `p.loanId`: the reward to the
     *         caller, the handling fee and the interest's treasury share to
     *         the treasury, the lender side's part held for the lender
     *         position, the principal retired and the interest clock restarted
     *         on what is left. Then the health is read again and must be at
     *         least the loan's target.
     * @dev    Self-call only, from the sale hosts, which hold the Diamond
     *         guard; the proceeds are on the Diamond and the collateral record
     *         is already lowered. The interest due is paid first and in full,
     *         because the interest clock restarts.
     */
    function bookPartSale(PartSale calldata p) external returns (PartSaleOutcome memory o) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[p.loanId];
        uint256 segmentGross = LibEntitlement.grossBorrowInterest(loan);
        (o.interestPaid,) = LibEntitlement.splitSettledInterest(loan, segmentGross);
        LibLiquidationForm.Division memory d =
            LibLiquidationForm.divide(loan, o.interestPaid, p.proceeds, p.rewardBps);
        if (!d.covers || d.debtAfter == 0) {
            revert PartSaleNotBookable(p.loanId, p.proceeds, o.interestPaid, loan.principal);
        }
        o.principalRepaid = d.repaid - o.interestPaid;
        o.lateFee = d.lateFee;
        o.handlingFee = d.fee;
        o.keeperBonus = d.bonus;
        // A reward books nobody by what arrives (LibDelivery outcome 3).
        if (d.bonus > 0) LibDelivery.pushOut(loan.principalAsset, p.keeper, d.bonus);
        _payTreasury(loan, o);
        o.lenderPaid = d.repaid + d.lateFee - o.treasuryCut;
        if (o.lenderPaid > 0) _holdForLender(loan, o);

        LibInterestLedger.reducePrincipal(s, loan, o.principalRepaid, o.principalRepaid);
        LibInterestLedger.restartAccrual(loan, segmentGross);
        LibPeriodicInterest.closeCoveredPeriods(loan, p.loanId, true);

        o.healthAfter = _health(loan);
        (, uint256 target) = _figures(p.loanId);
        if (o.healthAfter < target) revert PartSaleBelowTarget(p.loanId, o.healthAfter, target);
        // #3538 — health is back: this fall's failed-sale record ends.
        LibFallbackGate.endIfRecovered(p.loanId);
        _state(loan, p, o);
    }

    /// @dev The treasury's two parts: its share of the interest and late fee,
    ///      lowered by the lender's own discount, and the handling fee. Each
    ///      is moved to the treasury, or kept under a lien for it in the
    ///      borrower's vault when the token refuses the treasury.
    function _payTreasury(LibVaipakam.Loan storage loan, PartSaleOutcome memory o) private {
        uint256 interest = o.interestPaid + o.lateFee;
        (o.treasuryCut,) = LibEntitlement.splitTreasury(loan, interest);
        (, o.treasuryCut) = LibLenderYieldFeeHost.resolve(
            loan.id, LibPositionNFT.ownerOf(loan.lenderTokenId), interest, o.treasuryCut
        );
        o.treasuryReceived =
            LibFacet.treasuryShareOrPark(2, loan.borrower, loan.id, loan.principalAsset, o.handlingFee);
        o.treasuryReceived += LibFacet.treasuryShareOrPark(
            2,
            loan.borrower,
            loan.id,
            loan.principalAsset,
            o.treasuryCut,
            LibFeeFloor.interest(interest, loan.treasuryFeeBps)
        );
    }

    /// @dev The lender side's part, held for the lender position (or parked
    ///      when the token refuses the lender's vault) through the settlement
    ///      host: open seller claims first. All of it arrives or the step is
    ///      undone.
    function _holdForLender(LibVaipakam.Loan storage loan, PartSaleOutcome memory o) private {
        uint256 interest = o.interestPaid + o.lateFee;
        LibDelivery.requireFull(
            loan.principalAsset,
            o.lenderPaid,
            abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        SettlementLegFacet.holdLenderResidentOrPark,
                        (
                            LibVaipakam.LegTerms(
                                loan.id,
                                loan.lenderTokenId,
                                LibVaipakam.LegPurpose.Repayment,
                                loan.principalAsset,
                                o.lenderPaid,
                                o.principalRepaid
                            ),
                            loan.borrower,
                            interest,
                            interest - o.treasuryCut
                        )
                    ),
                    bytes4(0)
                ),
                (uint256)
            )
        );
    }

    /// @dev State the step: the whole division for either kind, and for one
    ///      collateral asset the loan's own change and its late fee.
    function _state(LibVaipakam.Loan storage loan, PartSale calldata p, PartSaleOutcome memory o) private {
        emit PartSaleSettled(
            p.loanId,
            p.keeper,
            p.slice,
            p.need,
            p.proceeds,
            o.principalRepaid,
            o.interestPaid,
            o.lateFee,
            o.lenderPaid,
            o.treasuryCut,
            o.handlingFee,
            o.treasuryReceived,
            o.keeperBonus,
            o.healthAfter
        );
        if (p.pledged != 0) {
            emit RiskFacet.LoanPartiallyLiquidated(
                p.loanId,
                p.keeper,
                (p.sold * LibVaipakam.BASIS_POINTS) / p.pledged,
                p.sold,
                p.proceeds,
                o.principalRepaid,
                o.interestPaid,
                o.healthAfter
            );
        }
        if (o.lateFee != 0) {
            emit PartialRepayLateFee(
                p.loanId, o.principalRepaid, o.lateFee, LibLoanClock.lateFeeStart(loan, block.timestamp)
            );
        }
    }
}
