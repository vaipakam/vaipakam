// src/facets/AutoExtendChargeFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLenderYieldFeeHost} from "../libraries/LibLenderYieldFeeHost.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
import {LibLoanTerms} from "../libraries/LibLoanTerms.sol";
import {LibLienDraw} from "../libraries/LibLienDraw.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibBorrowing} from "../libraries/LibBorrowing.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibReadyBalance} from "../libraries/LibReadyBalance.sol";
import {LibEntitlement} from "../libraries/LibEntitlement.sol";
import {LibInterestLedger} from "../libraries/LibInterestLedger.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibHolderStepGuard} from "../libraries/LibHolderStepGuard.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {StandingInstructionPlanFacet} from "./StandingInstructionPlanFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  AutoExtendChargeFacet
 * @author Vaipakam Developer Team
 * @notice What an in-place loan extension charges, and where the money goes:
 *         the closing window's interest and any late fee (the lender side
 *         after seller claims, and the treasury), and the initiation fee for
 *         the term the extension adds (the treasury). All of it is drawn from
 *         the borrower-position holder's payment reserve for the loan first,
 *         then their other free vault balance.
 * @dev    Split off `AutoLifecycleFacet` along the decide / pay seam when
 *         that facet passed EIP-170. Since #4192 it is called by the one host
 *         of a loan's change of terms (`LoanTermsFacet.changeTerms`), which
 *         self-calls {chargeExtension} for the money before it rewrites the
 *         row. One behaviour across a self-call, so the
 *         two are refreshed together. Diamond-internal: the caller already
 *         holds the Diamond's reentrancy guard and passed the pause check.
 *         The events and the error below are declared here byte-identical to
 *         their former declarations on `AutoLifecycleFacet`, so their topic
 *         hashes and selector are unchanged.
 */
contract AutoExtendChargeFacet is IVaipakamErrors {
    /// @notice #2814 — an extension charged the borrower-position holder's
    ///         vault: `fromReserve` out of their reserve for the loan, and
    ///         `fromFree` out of their other free balance of the asset.
    /// @param reserved What the holder still has in the payment reserve for
    ///                 the loan's borrowing after the draw.
    /// @custom:event-category state-change/vault-mutation
    event ExtendChargeDrawn(
        uint256 indexed loanId,
        address indexed holder,
        address asset,
        uint256 fromReserve,
        uint256 fromFree,
        uint256 reserved
    );

    /// @notice #3649 — an extension added to the term the initiation fee is
    ///         paid for, and the borrower-position holder paid the added fee
    ///         to the treasury out of their vault.
    /// @param fee         The added fee, after the holder's discount.
    /// @param paidDays    The term paid for before the extension.
    /// @param newPaidDays The term paid for after it.
    /// @custom:event-category state-change/loan-mutation
    event ExtensionFeeCharged(
        uint256 indexed loanId,
        address indexed payer,
        address asset,
        uint256 fee,
        uint256 paidDays,
        uint256 newPaidDays
    );

    // ─── Errors ──────────────────────────────────────────────────────

    /// @notice #3649 — the extension's added initiation fee is above the
    ///         largest the borrower's extension limits allow.
    error ExtensionFeeAboveCap(uint256 fee, uint256 cap);

    /// @notice The extension's whole charge is more than the borrower
    ///         holder's vault can pay for it now.
    /// @param charge    Interest, late fee and added initiation fee.
    /// @param available What the reserve and the other free balance can pay.
    error ExtensionUnderfunded(uint256 charge, uint256 available);

    // ─── The charge ──────────────────────────────────────────────────

    /// @notice Charge an extension of `loanId`: the closing window's interest
    ///         plus any late fee ({LibAutoExtend.chargeAt}, the one rule the
    ///         funding view reads too), then the initiation fee for the added
    ///         term up to the borrower's limit. Called only by
    ///         `LoanTermsFacet.changeTerms`, through the Diamond, before it
    ///         rewrites the loan row.
    /// @param  loanId          The loan being extended.
    /// @param  borrowerHolder  The borrower-position holder, who pays.
    /// @param  lenderHolder    The lender-position holder, whose fee discount
    ///                         applies and for whose position the lender side
    ///                         is held (after open seller claims).
    /// @param  newEndTime      The loan's end after the change, or 0 when no
    ///                         day is added (no fee).
    /// @param  maxExtensionFee The largest added initiation fee the borrower's
    ///                         limits allow.
    /// @return charged         What the borrower's side paid, part by part.
    function chargeExtension(
        uint256 loanId,
        address borrowerHolder,
        address lenderHolder,
        uint256 newEndTime,
        uint256 maxExtensionFee
    ) external returns (LibLoanTerms.Charged memory charged) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // ── Accrued-interest math + treasury / lender split ──────────
        // The charge is {LibAutoExtend.chargeAt}'s, the one rule the funding view
        // reads too: the closing window's interest plus any late fee, split
        // between the lender side and the treasury below.
        (charged.interest, charged.lateFee) = LibAutoExtend.chargeAt(loanId, loan, block.timestamp);
        if (charged.interest + charged.lateFee > 0) {
            // The loan's own recorded share, through `splitTreasury`. Codex
            // round-6 P2 — split `interest + lateFee` so late fees
            // participate in the treasury cut, matching
            // `LibSettlement.computeRepayment` (`treasuryShare +
            // lenderShare == interest + lateFee`).
            uint256 totalInterestLike = charged.interest + charged.lateFee;
            (uint256 treasuryShare, uint256 lenderShare) =
                LibEntitlement.splitTreasury(loan, totalInterestLike);
            // The lender's discount, by the one host every settlement uses
            // (#1383), for the CURRENT holder of the lender position (#1392):
            // the party {_routeInterest} holds the interest for below. A
            // position that changed hands keeps the paid Full tariff's part,
            // which belongs to the loan, and takes its new holder's own tier.
            {
                (uint256 lenderExtra, uint256 newTreasury) =
                    LibLenderYieldFeeHost.resolve(
                        loanId,
                        lenderHolder,
                        totalInterestLike,
                        treasuryShare
                    );
                if (lenderExtra > 0) {
                    lenderShare += lenderExtra;
                    treasuryShare = newTreasury;
                }
            }
            _routeInterest(
                loan,
                borrowerHolder,
                totalInterestLike,
                lenderShare,
                treasuryShare
            );
        }
        // #3649 — the initiation fee for the added term, from the same vault,
        // within the borrower's limit. Priced before the row changes.
        charged.extensionFee = _chargeExtensionFee(loan, borrowerHolder, newEndTime, maxExtensionFee);
    }

    /// @dev Moves accrued interest from the borrower-NFT owner's vault
    ///      to the lender side + treasury. Factored out so
    ///      {chargeExtension} stays under viaIR's stack budget.
    ///      #1209 / #1808 — the open seller claims are paid first out of the
    ///      interest ({LibInterestLedger.paySellersFirst}); the rest is held for the
    ///      lender position.
    function _routeInterest(
        LibVaipakam.Loan storage loan,
        address borrowerHolder,
        uint256 interestGross,
        uint256 lenderShare,
        uint256 treasuryShare
    ) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address principalAsset = loan.principalAsset;
        // 1. Withdraw the full accrued interest from the borrower's
        //    vault to the diamond itself. #2814 — the holder's reserve for
        //    this loan pays first (released here so the vault guard sees it
        //    free), then their other free balance; the event states the
        //    split. #2440 — a consented extension, not a forced close-out:
        //    refused unless all of it arrived, so the lender and the treasury
        //    are never paid out of the Diamond's other balance.
        _drawFromHolder(loan, borrowerHolder, lenderShare + treasuryShare);
        // 2. Forward treasury share + record accrual. #2440 — measured,
        //    accrued as it arrived (TreasuryFeeFacet).
        //    #3396 — a refused share goes back into the holder's vault, where
        //    it was drawn from, under a lien for the treasury (source 2).
        LibFacet.treasuryShareOrPark(2, borrowerHolder, loan.id, principalAsset, treasuryShare, LibFeeFloor.interest(interestGross, loan.treasuryFeeBps));
        // 3. Seller claims first, then the lender position, through
        //    the settlement seam (#3268) as a repayment leg with no principal.
        //    The holder's part is held in the stored lender's vault for the
        //    position, as every other open-loan lender payment is (#3629),
        //    until its holder collects it, and the leg books it.
        //    No park: a longer term is consented and optional, so a refusal
        //    reverts it and the loan keeps its old terms.
        if (lenderShare > 0) {
            LibFacet.crossFacetCall(
                abi.encodeCall(
                    SettlementLegFacet.payExtensionInterest,
                    (
                        LibVaipakam.LegTerms(
                            loan.id,
                            loan.lenderTokenId,
                            LibVaipakam.LegPurpose.Repayment,
                            principalAsset,
                            lenderShare,
                            0
                        ),
                        borrowerHolder,
                        interestGross
                    )
                ),
                bytes4(0)
            );
        } else {
            // Nothing for the lender side: the ledger still records the
            // interest seam and the holder's paid figure, as before.
            (uint256 sellersGross,,) = LibInterestLedger.paySellersFirst(
                s, loan, true, borrowerHolder, principalAsset, interestGross, 0
            );
            LibInterestLedger.holderPaid(s, loan, interestGross - sellersGross);
        }
    }


    /// @dev The renewal fence (BorrowingDesign §5, ruling 4): what an
    ///      extension of `loan` may draw from `holder`'s payment reserve,
    ///      sized by the plan host next to the payment step's own sizing
    ///      (`StandingInstructionPlanFacet.extensionReserveRoom`). A failed
    ///      read reverts: an extension never guesses the fence.
    function _reserveRoom(LibVaipakam.Loan storage loan, address holder) private view returns (uint256) {
        return abi.decode(
            LibFacet.crossFacetStaticCall(
                abi.encodeCall(StandingInstructionPlanFacet.extensionReserveRoom, (loan.id, holder)), bytes4(0)
            ),
            (uint256)
        );
    }

    /// @dev #2814 — the one way an extension takes money from the
    ///      borrower-position holder: their reserve for this loan's borrowing
    ///      first, within the renewal fence ({_reserveRoom})
    ///      (released here so the vault guard sees it free), then their other
    ///      free balance of the asset, the depository ledger's withdrawable
    ///      part first. Refused unless all of it arrives at the Diamond: an
    ///      extension is consented, not forced, so nobody is ever paid out of
    ///      the Diamond's other balance. The event states the split.
    function _drawFromHolder(
        LibVaipakam.Loan storage loan,
        address holder,
        uint256 amount
    ) private {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address asset = loan.principalAsset;
        uint256 b = LibBorrowing.current(s, loan.id);
        uint256 room = _reserveRoom(loan, holder);
        uint256 fromReserve = room < amount ? room : amount;
        if (fromReserve != 0) {
            LibEncumbrance.unlienBorrowingReserve(b, holder, 0, asset, fromReserve);
        }
        uint256 reserved = b == 0 ? 0 : s.borrowingPaymentReserve[b][holder];
        // The rest is the holder's other free vault balance: the depository
        // ledger (what of it they may withdraw) pays first, and a protected
        // holder may spend only its Ready balance on it (#3344).
        LibDepositoryLedger.debit(holder, asset, 0, amount - fromReserve);
        LibReadyBalance.spendViaHost(holder, asset, amount - fromReserve);
        emit ExtendChargeDrawn(loan.id, holder, asset, fromReserve, amount - fromReserve, reserved);
        // #4211 — two moves, named by where the money came from: the reserve
        // part as a reserve draw (exempt by the lien proof above), the part
        // beyond it as a holder payment, which the outflow policy's
        // holder-step guard refuses while the borrower side is newly held or
        // the account is locked. Paid wholly from the reserve, it runs.
        uint256 before = LibLienDraw.open(holder, asset, fromReserve);
        LibVaultOutflow.toDiamondExact(holder, asset, fromReserve, loan.id, OutflowReason.STANDING_INSTRUCTION);
        LibLienDraw.close(holder, asset, before);
        LibVaultOutflow.toDiamondExact(holder, asset, amount - fromReserve, loan.id, OutflowReason.HOLDER_PAYMENT);
    }

    /// @notice Revert with what would stop {chargeExtension} from taking its
    ///         whole charge out of `borrowerHolder`'s vault now: a fee above
    ///         the borrower's limit, a balance that falls short, or a balance
    ///         beyond the reserve that the holder may not use yet (the
    ///         position newly held, the account locked). The plan of an
    ///         extension asks it, so the preview and the run name the same
    ///         refusal.
    /// @return charge What {chargeExtension} would take.
    function requireExtensionFunded(
        uint256 loanId,
        address borrowerHolder,
        uint256 newEndTime,
        uint256 maxExtensionFee
    ) external view returns (uint256 charge) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (uint256 interest, uint256 lateFee) = LibAutoExtend.chargeAt(loanId, loan, block.timestamp);
        (uint256 fee,,) = _extensionFee(loan, borrowerHolder, newEndTime, maxExtensionFee);
        charge = interest + lateFee + fee;
        uint256 room = _reserveRoom(loan, borrowerHolder);
        if (charge <= room) return charge;
        (uint8 code, uint256 opensAt) = LibHolderStepGuard.blockerViaHost(loanId, borrowerHolder);
        if (code == LibHolderStepGuard.LOCKED) {
            revert LibProtectedAccount.PositionNftsLocked(borrowerHolder);
        }
        if (code == LibHolderStepGuard.NEWLY_HELD) revert BorrowerSideNewlyHeld(loanId, opensAt);
        uint256 available = room + LibAutoExtend.payableBeyondReserve(borrowerHolder, loan.principalAsset);
        if (charge > available) revert ExtensionUnderfunded(charge, available);
    }

    /// @dev {LibAutoExtend.addedFee} for the term up to `newEndTime`, refused
    ///      above `cap`: for the charge and for {requireExtensionFunded}.
    function _extensionFee(LibVaipakam.Loan storage loan, address holder, uint256 newEndTime, uint256 cap)
        private
        view
        returns (uint256 fee, uint256 paidDays, uint256 newPaidDays)
    {
        (fee, paidDays, newPaidDays) = LibAutoExtend.addedFee(loan, holder, newEndTime);
        if (fee > cap) revert ExtensionFeeAboveCap(fee, cap);
    }

    /// @dev #3649 — charge the initiation fee for the term the extension
    ///      adds ({LibInitiationFee.extensionFee}), after the holder's
    ///      discount. The hold-tier discount applies as at acceptance; the
    ///      Full bonus does not, since an extension pays no fresh tariff.
    ///      Refused above the borrower's limit. The fee goes to the treasury
    ///      whole: an extension's added fee carries no matcher share.
    function _chargeExtensionFee(
        LibVaipakam.Loan storage loan,
        address holder,
        uint256 newEndTime,
        uint256 cap
    ) private returns (uint256 fee) {
        uint256 paidDays;
        uint256 newPaidDays;
        (fee, paidDays, newPaidDays) = _extensionFee(loan, holder, newEndTime, cap);
        if (newPaidDays == paidDays) return 0;
        loan.lifPaidDays = uint32(newPaidDays);
        if (fee > 0) {
            _drawFromHolder(loan, holder, fee);
            // #4226 — no slices: split between the treasury and the reserve
            // like an initiation fee's remainder. #3396 — a refused fee goes
            // back into the holder's vault under a lien for the treasury
            // (source 2).
            LibFacet.treasuryShareOrPark(2, holder, loan.id, loan.principalAsset, fee, LibFeeFloor.extension());
        }
        emit ExtensionFeeCharged(loan.id, holder, loan.principalAsset, fee, paidDays, newPaidDays);
    }
}
