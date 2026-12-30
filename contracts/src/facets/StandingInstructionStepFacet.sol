// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IBasketHealth} from "../interfaces/IBasketHealth.sol";
import {IBasketLienHost} from "../interfaces/IBasketLienHost.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibLiveOrder} from "../libraries/LibLiveOrder.sol";
import {LibInterestPayment, IInterestPaymentHost} from "../libraries/LibInterestPayment.sol";
import {LibLienDraw} from "../libraries/LibLienDraw.sol";
import {LibLoanCollateral} from "../libraries/LibLoanCollateral.sol";
import {LibPeriodicInterest} from "../libraries/LibPeriodicInterest.sol";
import {LibPriceRead} from "../libraries/LibPriceRead.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {CollateralLienFacet} from "./CollateralLienFacet.sol";
import {ConsolidationFacet} from "./ConsolidationFacet.sol";
import {RiskFacet} from "./RiskFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {StandingInstructionFacet} from "./StandingInstructionFacet.sol";
import {TreasuryParkFacet} from "./TreasuryParkFacet.sol";

/**
 * @title StandingInstructionStepFacet — the per-loan steps of the standing instructions (#3681).
 * @notice The step a walk runs on ONE loan: its top-up from the collateral
 *         reserve, one interest payment from the payment reserve, and the
 *         reserve-paid legs of a due repayment. Every entry is reached only by
 *         a self-call of the Diamond, so nobody calls them directly and each
 *         loan's step unwinds alone when it fails.
 *
 * @dev    Split off `StandingInstructionFacet`, which keeps the reserve's
 *         funding, the settings and the two walks, when wave 9's basket
 *         top-up and wave 10's shared top-up together took it over EIP-170.
 *         Same storage, same selectors; the events and errors are still
 *         `StandingInstructionFacet`'s declarations, used by name, so their
 *         topics are unchanged. The two are one behaviour across a self-call
 *         and are refreshed together, with `RepayFacet`, whose reserve-paid
 *         repayment calls {payRepaymentFromReserve}: a caller refreshed
 *         without this host reverts `FunctionDoesNotExist` on every step (a
 *         hard revert, never an unchecked payment).
 */
contract StandingInstructionStepFacet is DiamondReentrancyGuard {
    uint8 private constant RESERVE_PAYMENT = 0;
    uint8 private constant RESERVE_COLLATERAL = 1;
    /// @dev `SettlementLegFacet`'s source for a share already in a vault.
    uint8 private constant FROM_VAULT = 1;

    /// @notice One loan's top-up. Self-only, run by `StandingInstructionFacet.runCollateralTopUp` as
    ///         one attempt under the Diamond guard. A moved position is
    ///         consolidated into the owner's vault first; one that cannot be
    ///         reverts `TopUpNotConsolidated`. Every outcome but a top-up
    ///         reverts, so a loan the walk skips is left exactly as it was,
    ///         an order anyone posted included. `onePriceSource` is the plan's
    ///         own answer and `runner` the account that ran the walk, both stated
    ///         on the event.
    function topUpLoan(
        uint256 borrowingId,
        uint256 loanId,
        uint256 amount,
        uint256 hfBefore,
        bool onePriceSource,
        address runner
    ) external nonReentrant {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address holder = s.borrowings[borrowingId].owner;
        // A live order gives way or refuses, as when the holder adds it.
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.CollateralAdded, holder);
        if (loan.borrower != holder) {
            LibFacet.crossFacetCall(
                abi.encodeCall(ConsolidationFacet.eagerConsolidateBothSides, (loanId)), bytes4(0)
            );
            if (loan.borrower != holder) revert StandingInstructionFacet.TopUpNotConsolidated(loanId);
        }
        s.loanRunState[loanId].lastTopUpAt = uint64(block.timestamp);
        if (LibLoanCollateral.isBasket(loan)) {
            _topUpBasketLeg(borrowingId, loanId, holder, amount, hfBefore, onePriceSource, runner);
            return;
        }
        // The reserve leaves the encumbrance and joins the loan's collateral
        // lien, in the same vault: no tokens move.
        uint256 left = LibEncumbrance.unlienBorrowingReserve(
            borrowingId, holder, RESERVE_COLLATERAL, LibLoanCollateral.asset(loan), amount
        );
        LibLoanCollateral.add(loan, amount);
        LibFacet.crossFacetCall(abi.encodeCall(CollateralLienFacet.incrementCollateralLien, (loanId, amount)), bytes4(0));
        (bool ok, uint256 hfAfter) = _healthFactor(loanId);
        emit StandingInstructionFacet.CollateralTopUpRun(
            loanId,
            borrowingId,
            holder,
            amount,
            LibLoanCollateral.amount(loan),
            hfBefore,
            hfAfter,
            left,
            runner,
            ok,
            onePriceSource
        );
    }


    /// @dev #4537 A4 — one basket loan's top-up: the named leg's asset leaves
    ///      the borrowing's collateral reserve and joins that leg's record and
    ///      its lien (`CollateralLienFacet.incrementBasketLegLien`), in the same
    ///      vault: no tokens move.
    function _topUpBasketLeg(
        uint256 borrowingId,
        uint256 loanId,
        address holder,
        uint256 amount,
        uint256 hfBefore,
        bool onePriceSource,
        address runner
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        address asset = s.borrowings[borrowingId].reserveLegAsset;
        (bool found, uint256 idx) = LibLoanCollateral.legIndexOf(loan, asset);
        if (!found) revert StandingInstructionFacet.ReserveLegInvalid(borrowingId, asset);
        uint256 left = LibEncumbrance.unlienBorrowingReserve(borrowingId, holder, RESERVE_COLLATERAL, asset, amount);
        LibLoanCollateral.addToLeg(loan, idx, amount);
        LibFacet.crossFacetCall(abi.encodeCall(IBasketLienHost.incrementBasketLegLien, (loanId, idx, amount)), bytes4(0));
        (bool ok, bytes memory ret) =
            LibPriceRead.trySelfRead(abi.encodeCall(IBasketHealth.basketHealthFactor, (loanId)));
        ok = ok && ret.length >= 32;
        uint256 hfAfter = ok ? abi.decode(ret, (uint256)) : 0;
        emit StandingInstructionFacet.BasketLegTopUpRun(
            loanId,
            borrowingId,
            holder,
            asset,
            idx,
            amount,
            LibLoanCollateral.legs(loan)[idx].amount,
            hfBefore,
            hfAfter,
            left,
            runner,
            ok,
            onePriceSource
        );
    }

    /// @notice One interest payment: drawn from the owner's payment reserve
    ///         for the borrowing, booked once, and the periods it covers
    ///         closed (#3779).
    ///         Self-only, run by `StandingInstructionFacet.runPayments` as one attempt under the
    ///         Diamond guard, so a delivery the token refuses undoes the whole
    ///         payment and the loan is skipped by name.
    function payInterestFromReserve(uint256 borrowingId, uint256 loanId, address holder, uint256 amount)
        external
        nonReentrant
    {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        // A live order gives way or refuses, as when the holder pays.
        LibLiveOrder.makeWay(loanId, LibLiveOrder.OrderEnd.InterestPaid, holder);
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        _drawPayment(borrowingId, loanId, holder, loan.principalAsset, amount);
        // The one interest booking, shared with the periodic forced sale.
        (, uint256 settled) = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(
                    IInterestPaymentHost.bookInterestPayment,
                    (loanId, amount, amount, LibInterestPayment.SOURCE_PAYMENT_RESERVE, holder)
                ),
                bytes4(0)
            ),
            (uint256, uint256)
        );
        // The period is credited only with interest that arrived.
        if (settled != amount) revert IVaipakamErrors.TokenDeliveryShort(loan.principalAsset, amount, settled);
        // #3779 — the settled interest is the period's record: every period
        // that is over and now has nothing short closes inline, through the
        // one close rule.
        LibPeriodicInterest.closeCoveredPeriods(loan, loanId, true);
    }

    /// @notice The reserve-paid legs of a due repayment: the borrowing's
    ///         payment reserve is released for exactly `treasuryShare +
    ///         lenderDue`, then the treasury share goes through the fee host
    ///         and the lender's due into the stored lender's vault, each
    ///         refused unless it all arrives. A refused leg parks in
    ///         `holder`'s vault under a lien, as after a hand repayment.
    /// @dev    Reached only by self-call from `RepayFacet.repayLoan` on the
    ///         reserve path, which computed both amounts and books the
    ///         repayment. The borrowing is the loan's: the walk bound the
    ///         repayment only to a loan that counts in it.
    /// @param  t     #3268 — the lender's due as a lender leg: its amount is
    ///               the due and its principal part what it repays.
    /// @param  basis The treasury share's fee basis (#3649 stage 3).
    /// @return lenderParked Whether the lender's due was parked.
    function payRepaymentFromReserve(
        LibVaipakam.LegTerms calldata t,
        address holder,
        uint256 treasuryShare,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external returns (bool lenderParked) {
        if (msg.sender != address(this)) revert IVaipakamErrors.UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 loanId = t.loanId;
        address asset = t.asset;
        uint256 lenderDue = t.amount;
        // The reserve is reduced by the whole amount whatever happens next,
        // so a parked leg is never "unused reserve" its depositor could take.
        LibEncumbrance.unlienBorrowingReserve(
            s.borrowingOf[loanId], holder, RESERVE_PAYMENT, asset, treasuryShare + lenderDue
        );
        bool treasuryParked;
        if (treasuryShare != 0) {
            (, treasuryParked) = abi.decode(
                LibFacet.crossFacetCallReturn(
                    abi.encodeCall(
                        TreasuryParkFacet.treasuryShareOrPark, (FROM_VAULT, holder, loanId, asset, treasuryShare, basis)
                    ),
                    IVaipakamErrors.TreasuryTransferFailed.selector
                ),
                (uint256, bool)
            );
        }
        // #4211 (S5) — the proof that the lender's due draws the reserve's
        // lien, consumed by the outflow policy's guard on the delivery and
        // ended with it. The treasury share is the step's fee and needs none.
        uint256 before = LibLienDraw.open(holder, asset, lenderDue);
        lenderParked = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(SettlementLegFacet.deliverLenderDueFromVaultOrPark, (t, holder)),
                IVaipakamErrors.VaultDepositFailed.selector
            ),
            (bool)
        );
        LibLienDraw.close(holder, asset, before);
        emit StandingInstructionFacet.RepaymentLegsFromReserve(loanId, holder, treasuryShare, lenderDue, treasuryParked, lenderParked);
    }

    function _healthFactor(uint256 loanId) private view returns (bool ok, uint256 hf) {
        bytes memory ret;
        (ok, ret) = LibPriceRead.trySelfRead(abi.encodeCall(RiskFacet.calculateHealthFactor, (loanId)));
        if (ok && ret.length >= 32) hf = abi.decode(ret, (uint256));
        else ok = false;
    }

    /// @dev The payment reserve's draw for an interest payment: released from
    ///      the reserve, then out of the owner's vault to the Diamond, refused
    ///      unless all of it arrives.
    function _drawPayment(uint256 b, uint256 loanId, address holder, address asset, uint256 amount) private {
        LibEncumbrance.unlienBorrowingReserve(b, holder, RESERVE_PAYMENT, asset, amount);
        // Paying interest stays open to a flagged owner, as repaying does.
        // #4211 (S5) — the proof that this draw is the reserve's.
        uint256 before = LibLienDraw.open(holder, asset, amount);
        LibSanctionedLock.pullToDiamondExact(
            LibVaipakam.storageSlot(), holder, asset, amount, loanId, OutflowReason.STANDING_INSTRUCTION
        );
        LibLienDraw.close(holder, asset, before);
    }
}
