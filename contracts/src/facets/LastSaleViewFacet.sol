// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibBasketSale} from "../libraries/LibBasketSale.sol";
import {LibCollateralSettlement} from "../libraries/LibCollateralSettlement.sol";
import {LibCompliance} from "../libraries/LibCompliance.sol";
import {LibFallback} from "../libraries/LibFallback.sol";
import {LibLastSale} from "../libraries/LibLastSale.sol";
import {LibLoanClock} from "../libraries/LibLoanClock.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPausable} from "../libraries/LibPausable.sol";
import {LibPriceGuard} from "../libraries/LibPriceGuard.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {LibRepayWindow} from "../libraries/LibRepayWindow.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {ILastSale} from "../interfaces/ILastSale.sol";
import {IPriceGuardConfig} from "../interfaces/IPriceGuardConfig.sol";
import {IPriceSilence} from "../interfaces/IPriceSilence.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {BasketReduceFacet} from "./BasketReduceFacet.sol";
import {ForcedSaleFacet} from "./ForcedSaleFacet.sol";
import {OracleFacet} from "./OracleFacet.sol";

/**
 * @title  LastSaleViewFacet
 * @author Vaipakam Developer Team
 * @notice Every question about the last resort of a loan whose price source
 *         ended (#3640), answered in one place: whether it may run, whether
 *         its last sale can start or be bought now and at what price, and
 *         whether the default hands the collateral over. `LastSaleFacet` acts
 *         only on these answers, and so do the default, the basket's split and
 *         the lender advance, so none can judge the source by a rule of its
 *         own. It changes nothing.
 *
 *         The guard alone says that a source has ended, worked out in the call
 *         that asks ({IPriceSilence.silenceRecord}).
 */
contract LastSaleViewFacet is ILastSale, IVaipakamErrors {
    // ─── Reads ────────────────────────────────────────────────────────────

    /// @notice Where loan `loanId` stands: the silent source, the dates, what
    ///         is for sale, the price now and why the next step would be
    ///         refused, if it would. A read at the guard, so it needs the gas
    ///         a price read needs.
    /// @param loanId The loan.
    function lastSale(uint256 loanId) external view returns (LastSaleView memory v) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active || !LibVaipakam.loanPriced(loan)) return v;
        (bytes memory refusal, address asset, IPriceSilence.SilenceRecord memory rec) = _buyRefusal(s, loanId, loan);
        if (asset == address(0)) return v;
        v.refusal = refusal;
        v.silentAsset = asset;
        v.source = rec.source;
        v.recordedAt = rec.recordedAt;
        v.confirmedAt = rec.confirmedAt;
        v.countedFor = rec.countedFor;
        v.waitFor = rec.waitFor;
        v.saleFor = rec.saleFor;
        (v.lotAssets, v.lots) = LibLastSale.lotOf(loan);
        v.payAsset = loan.principalAsset;
        v.owed = LibCollateralSettlement.liveFloor(loanId, block.timestamp);
        LibVaipakam.LastSale storage sale = s.lastSales[loanId];
        if (!LibLastSale.standsOn(sale, loan, asset, rec)) {
            // The refusal of the start, not of a purchase that can't be yet.
            (v.refusal,,) = _startRefusal(loanId, loan);
            (v.slowFrom, v.halvings) = _shape(loan, rec, v.owed);
            v.phase = v.refusal.length == 0 ? LastSalePhase.Open : LastSalePhase.Waiting;
            return v;
        }
        v.startedAt = sale.startedAt;
        (v.slowFrom, v.halvings) = (sale.slowFrom, sale.halvings);
        uint256 ran = LibLastSale.ranFor(sale);
        if (ran > sale.saleFor) {
            v.phase = LastSalePhase.InKind;
            return v;
        }
        v.phase = LastSalePhase.OnSale;
        v.endsAt = uint64(block.timestamp + sale.saleFor - ran);
        v.priceNow = LibLastSale.priceAt(sale, v.owed, ran);
    }

    /// @notice Whether the default of loan `loanId` closes it without a price
    ///         now, because its last sale is over, unsold, and the source has
    ///         still ended. False when the usual rule for a price applies: no
    ///         last sale stands or, on a basket, no source has ended or the
    ///         assets with a price cover the debt. Reverts {LastSaleRunning}
    ///         while the sale runs and, on a basket that needs one,
    ///         {LastSaleNotStarted} before it.
    /// @param loanId The loan.
    function lastResortInKind(uint256 loanId) external view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        LibVaipakam.LastSale storage sale = s.lastSales[loanId];
        bool basket = LibLoanCollateral.isBasket(loan);
        if (!basket && sale.startedAt == 0) return false;
        (address asset, IPriceSilence.SilenceRecord memory rec) = _mayRun(loan);
        bool stands = LibLastSale.standsOn(sale, loan, asset, rec);
        if (stands) {
            uint256 ran = LibLastSale.ranFor(sale);
            if (ran <= sale.saleFor) revert LastSaleRunning(loanId, block.timestamp + sale.saleFor - ran);
        }
        // A basket is asked at the start of its sale and again after the end.
        if (basket && rec.ended) {
            if (_pricedLegsCover(loanId)) return false;
            if (!stands) revert LastSaleNotStarted(loanId);
        }
        return stands;
    }

    /// @notice What a start of the last sale of `loanId` now would set, and
    ///         why it would be refused, if it would: the last resort is not
    ///         open, the loan's basket needs none, or a sale that stands runs
    ///         or is over.
    /// @param loanId The loan.
    function lastSaleStart(uint256 loanId) external view returns (LastSaleStart memory start) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (start.refusal, start.asset, start.rec) = _startRefusal(loanId, loan);
        if (start.refusal.length != 0) return start;
        LibVaipakam.LastSale storage sale = LibVaipakam.storageSlot().lastSales[loanId];
        if (LibLastSale.standsOn(sale, loan, start.asset, start.rec)) {
            start.refusal = _startedRefusal(loanId, sale);
            return start;
        }
        start.owed = LibCollateralSettlement.liveFloor(loanId, block.timestamp);
        (start.slowFrom, start.halvings) = _shape(loan, start.rec, start.owed);
    }

    /// @notice What the collateral of loan `loanId` costs in its last sale
    ///         now, and what the loan owes. Reverts with the refusal a
    ///         purchase would meet; the buyer's own screen and the most they
    ///         said to pay are the purchase's.
    /// @param loanId The loan.
    function lastSalePrice(uint256 loanId) external view returns (uint256 price, uint256 owed) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (bytes memory refusal,,) = _buyRefusal(s, loanId, s.loans[loanId]);
        LibRevert.bubble(refusal);
        owed = LibCollateralSettlement.liveFloor(loanId, block.timestamp);
        LibVaipakam.LastSale storage sale = s.lastSales[loanId];
        price = LibLastSale.priceAt(sale, owed, LibLastSale.ranFor(sale));
    }

    /// @notice The guard's record the last resort of loan `loanId` rests on,
    ///         and the asset it is of: the one whose source has ended, else
    ///         the first with a record that stands, else zero. `rec.ended`
    ///         says whether the last resort may run.
    /// @param loanId The loan.
    function lastResortRecord(uint256 loanId)
        external
        view
        returns (address asset, IPriceSilence.SilenceRecord memory rec)
    {
        return _mayRun(LibVaipakam.storageSlot().loans[loanId]);
    }

    /// @notice Whether loan `loanId`, which holds a basket, closes out without
    ///         a price of `asset`, one of its assets, now: the asset's source
    ///         has ended and the loan is past its grace period.
    /// @param loanId The loan.
    /// @param asset  The asset.
    function closesWithoutPrice(uint256 loanId, address asset) external view returns (bool) {
        return block.timestamp > LibLoanClock.graceEnd(LibVaipakam.storageSlot().loans[loanId]) && _record(asset).ended;
    }

    /// @notice Whether loan `loanId`, open and priced at opening, waits: an
    ///         asset of it has no price a close-out may use now, so its
    ///         default is refused, or its last resort may run. While it waits
    ///         it can still be repaid after its grace period
    ///         ({LibRepayWindow}). False for any other loan.
    /// @dev    Any refusal of the prices counts as waiting, except too little
    ///         gas, which reverts `PriceReadOutOfGas`: how much gas a caller
    ///         sends never decides the answer.
    /// @param loanId The loan.
    function waitsForPrice(uint256 loanId) public view returns (bool) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status != LibVaipakam.LoanStatus.Active || !LibVaipakam.loanPriced(loan)) return false;
        (bool priced,) = LibPriceRead.trySelfRead(abi.encodeCall(this.requireCloseOutPrices, (loanId)));
        if (!priced) return true;
        (, IPriceSilence.SilenceRecord memory rec) = _mayRun(loan);
        return rec.ended;
    }

    /// @notice Whether and why loan `loanId` can be repaid now, by its status
    ///         and its dates: what the repayments act on ({LibRepayWindow}).
    ///         Who may pay, a live order or request on the loan and the bounds
    ///         of a part repayment are theirs to refuse.
    /// @param loanId The loan.
    function repaymentWindow(uint256 loanId) external view returns (RepaymentWindow) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (loan.status == LibVaipakam.LoanStatus.FallbackPending) return RepaymentWindow.Fallback;
        if (loan.status != LibVaipakam.LoanStatus.Active || loan.id == 0) return RepaymentWindow.None;
        if (block.timestamp <= LibLoanClock.graceEnd(loan)) return RepaymentWindow.BeforeGraceEnd;
        if (LibRepayWindow.closedInFull(loan)) return RepaymentWindow.Closed;
        return LibRepayWindow.closedInPart(loan) ? RepaymentWindow.FullOnly : RepaymentWindow.WaitsForPrice;
    }

    /// @notice Reverts, with the read's own refusal, unless every asset of
    ///         loan `loanId` has a price a close-out may use
    ///         ({LibFallback.closeOutRate}, the rule of the default). An asset
    ///         of a basket nothing is left of is not asked about.
    /// @param loanId The loan.
    function requireCloseOutPrices(uint256 loanId) external view {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount != 0) LibFallback.closeOutRate(address(this), legs[i].asset, loan.principalAsset);
        }
    }

    // ─── The rules ────────────────────────────────────────────────────────

    /// @dev Whether the assets of basket loan `loanId` that have a price
    ///      cover, each at the least its sale may bring, everything the
    ///      default has to raise: the basket sale's own plan, which leaves
    ///      out an asset whose source has ended. Any refusal of the plan (a
    ///      price that is missing but not ended, or not vouched for) is
    ///      passed on, and the last resort waits with it.
    function _pricedLegsCover(uint256 loanId) private view returns (bool) {
        return BasketReduceFacet(address(this))
            .previewBasketSale(loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault).covered;
    }

    /// @dev Why the last sale can't start now, or empty: the last resort
    ///      isn't open, or the loan's basket needs none.
    function _startRefusal(uint256 loanId, LibVaipakam.Loan storage loan)
        private
        view
        returns (bytes memory refusal, address asset, IPriceSilence.SilenceRecord memory rec)
    {
        (refusal, asset, rec) = _openRefusal(loanId, loan);
        if (refusal.length == 0 && LibLoanCollateral.isBasket(loan)) refusal = _basketRefusal(loanId);
    }

    /// @dev Why a basket needs no last sale, or empty. A plan that can't be
    ///      made refuses with its own error.
    function _basketRefusal(uint256 loanId) private view returns (bytes memory) {
        try BasketReduceFacet(address(this))
            .previewBasketSale(loanId, ForcedSaleFacet.ForcedSaleKind.TimeBasedDefault)
        returns (LibBasketSale.Plan memory p) {
            return p.covered ? abi.encodeWithSelector(LastSaleNotNeeded.selector, loanId) : bytes("");
        } catch (bytes memory err) {
            return err;
        }
    }

    /// @dev The shape the sale's price has when it starts now.
    function _shape(LibVaipakam.Loan storage loan, IPriceSilence.SilenceRecord memory rec, uint256 owed)
        private
        view
        returns (uint256 slowFrom, uint8 halvings)
    {
        return LibLastSale.shapeOf(rec.halvings, rec.saleFor, LibLastSale.baseOf(loan, owed), owed);
    }

    /// @dev Why the last resort is not open for the loan now, as the exact
    ///      error, or empty; with the record it rests on.
    function _openRefusal(uint256 loanId, LibVaipakam.Loan storage loan)
        private
        view
        returns (bytes memory refusal, address asset, IPriceSilence.SilenceRecord memory rec)
    {
        if (loan.status != LibVaipakam.LoanStatus.Active) {
            return (abi.encodeWithSelector(InvalidLoanStatus.selector), asset, rec);
        }
        if (!LibVaipakam.loanPriced(loan)) return (abi.encodeWithSelector(LastResortUnpricedLoan.selector, loanId), asset, rec);
        (asset, rec) = _mayRun(loan);
        if (LibPausable.paused()) {
            refusal = abi.encodeWithSelector(LibPausable.EnforcedPause.selector);
        } else if (block.timestamp <= LibLoanClock.graceEnd(loan)) {
            refusal = abi.encodeWithSelector(NotDefaultedYet.selector);
        } else if (!OracleFacet(address(this)).sequencerHealthy()) {
            refusal = abi.encodeWithSelector(SequencerUnhealthy.selector);
        } else if (!rec.ended) {
            refusal = abi.encodeWithSelector(LastResortNotOpen.selector, loanId);
        } else if (!LibCompliance.mayDefault(loan)) {
            refusal = abi.encodeWithSelector(KYCRequired.selector);
        }
    }

    /// @dev Why a purchase would be refused now, or empty.
    function _buyRefusal(LibVaipakam.Storage storage s, uint256 loanId, LibVaipakam.Loan storage loan)
        private
        view
        returns (bytes memory refusal, address asset, IPriceSilence.SilenceRecord memory rec)
    {
        (refusal, asset, rec) = _openRefusal(loanId, loan);
        if (refusal.length != 0) return (refusal, asset, rec);
        LibVaipakam.LastSale storage sale = s.lastSales[loanId];
        if (!LibLastSale.standsOn(sale, loan, asset, rec)) {
            refusal = abi.encodeWithSelector(LastSaleNotStarted.selector, loanId);
        } else if (LibLastSale.ranFor(sale) > sale.saleFor) {
            refusal = abi.encodeWithSelector(LastSaleOver.selector, loanId);
        }
    }

    /// @dev Why a sale that stands can't start again.
    function _startedRefusal(uint256 loanId, LibVaipakam.LastSale storage sale) private view returns (bytes memory) {
        uint256 ran = LibLastSale.ranFor(sale);
        return ran > sale.saleFor
            ? abi.encodeWithSelector(LastSaleOver.selector, loanId)
            : abi.encodeWithSelector(LastSaleRunning.selector, loanId, block.timestamp + sale.saleFor - ran);
    }

    /// @dev Whether the last resort of `loan` may run now, as far as its
    ///         prices go: whether the source of one of its assets has ended.
    ///         The start of the sale, every purchase and the end in kind all
    ///         ask it in their own call. An asset of a basket nothing is left
    ///         of is not asked about.
    /// @return asset The asset whose source has ended: the one the loan's sale
    ///               started on while that is one of them, else the first
    ///               (collateral before the lending asset). When none has
    ///               ended, the first asset with a record that stands, or zero.
    /// @return rec   The guard's record for `asset`; `rec.ended` is the answer.
    function _mayRun(LibVaipakam.Loan storage loan)
        private
        view
        returns (address asset, IPriceSilence.SilenceRecord memory rec)
    {
        address started = LibVaipakam.storageSlot().lastSales[loan.id].asset;
        LibVaipakam.BasketLeg[] memory legs = LibLoanCollateral.legs(loan);
        for (uint256 i; i <= legs.length; ++i) {
            if (i < legs.length && legs[i].amount == 0) continue;
            address a = i < legs.length ? legs[i].asset : loan.principalAsset;
            IPriceSilence.SilenceRecord memory r = _record(a);
            if (r.ended ? (!rec.ended || a == started) : (asset == address(0) && r.recordedAt != 0)) {
                (asset, rec) = (a, r);
            }
        }
    }

    /// @dev The guard's record of `asset`, at the version in force, the one a
    ///      loan's prices are read at. The ONE place the last resort asks for
    ///      it: any further reason to hold an asset's last resort clears
    ///      `ended` here (#3437).
    function _record(address asset) private view returns (IPriceSilence.SilenceRecord memory) {
        address guard = address(LibPriceGuard.guard());
        (uint64 g, uint64 r) = IPriceGuardConfig(guard).priceVersion();
        return IPriceSilence(guard).silenceRecord(asset, g, r);
    }
}
