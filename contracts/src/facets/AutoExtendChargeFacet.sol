// src/facets/AutoExtendChargeFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibAutoExtend} from "../libraries/LibAutoExtend.sol";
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
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibInitiationFee} from "../libraries/LibInitiationFee.sol";
import {StandingInstructionPlanFacet} from "./StandingInstructionPlanFacet.sol";
import {SettlementLegFacet} from "./SettlementLegFacet.sol";
import {VPFIDiscountFacet} from "./VPFIDiscountFacet.sol";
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
 *         that facet passed EIP-170: `extendLoanInPlace` decides whether and
 *         how the loan is extended and rewrites the row; it self-calls
 *         {chargeExtension} for the money, at the same point in the step the
 *         charge ran inline before. One behaviour across a self-call, so the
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

    // ─── The charge ──────────────────────────────────────────────────

    /// @notice Charge an extension of `loanId`: the closing window's interest
    ///         plus any late fee ({LibAutoExtend.chargeAt}, the one rule the
    ///         funding view reads too), then the initiation fee for the added
    ///         term up to the borrower's limit. Called only by
    ///         `AutoLifecycleFacet.extendLoanInPlace`, through the Diamond,
    ///         before it rewrites the loan row.
    /// @param  loanId          The loan being extended.
    /// @param  borrowerHolder  The borrower-position holder, who pays.
    /// @param  lenderHolder    The lender-position holder, who is paid the
    ///                         lender side (after open seller claims).
    /// @param  newEndTime      The loan's end after the extension.
    /// @param  maxExtensionFee The largest added initiation fee the borrower's
    ///                         limits allow.
    /// @return accruedInterest The interest charged for the closing window.
    function chargeExtension(
        uint256 loanId,
        address borrowerHolder,
        address lenderHolder,
        uint256 newEndTime,
        uint256 maxExtensionFee
    ) external returns (uint256 accruedInterest) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        // ── Accrued-interest math + treasury / lender split ──────────
        // The charge is {LibAutoExtend.chargeAt}'s, the one rule the funding view
        // reads too: the closing window's interest plus any late fee, split
        // between the lender side and the treasury below.
        uint256 lateFee;
        (accruedInterest, lateFee) = LibAutoExtend.chargeAt(loanId, loan, block.timestamp);
        if (accruedInterest + lateFee > 0) {
            // Codex round-1 P2 — use the protocol's
            // `cfgTreasuryFeeBps` (resolved via `splitTreasury`)
            // rather than the hardcoded `TREASURY_FEE_BPS`. Codex
            // round-6 P2 — split `interest + lateFee` so late fees
            // participate in the treasury cut, matching
            // `LibSettlement.computeRepayment` (`treasuryShare +
            // lenderShare == interest + lateFee`).
            uint256 totalInterestLike = accruedInterest + lateFee;
            (uint256 treasuryShare, uint256 lenderShare) =
                LibEntitlement.splitTreasury(loan, totalInterestLike);
            // Codex round-4 P2 — if the original lender has VPFI yield-
            // fee consent + sufficient vault VPFI, pay the treasury cut
            // in VPFI from the lender's vault and route 100% of the
            // interest+lateFee to the lender in the lending asset.
            // Mirrors RepayFacet / PrecloseFacet / RefinanceFacet.
            // Codex round-5 P1 — the VPFI-payment delivery must only ever debit
            // the vault of the party that RECEIVES the interest.
            //
            // #1392 — that requirement used to be met with a
            // `lenderHolder == loan.lender` guard, because the old resolve
            // helper keyed the consent read and the vault debit on the stored
            // `loan.lender` internally. This facet does not consolidate
            // `loan.lender`, so on a TRANSFERRED lender position the guard
            // failed and the discount was skipped entirely — meaning a lender
            // who had paid the `C*` Full tariff lost the `+10%` they bought,
            // purely because the position changed hands.
            //
            // The helper is now parameterized on an explicit settling lender, so
            // the correct fix is to key it on `lenderHolder` — exactly the
            // party `_routeInterest` pays below — and drop the guard. Safe on
            // both deliveries: the Full `+10%` slice is loan-scoped
            // (`feeEntitlementByLoanId[loan.id]`) and therefore holder-
            // independent, the hold tier is an instant per-address lookup so the
            // new holder's own tier applies, and any VPFI vault debit is gated
            // on THAT holder's own stored consent inside `quoteYieldFee` (a
            // non-consenting holder still receives the bump, via the
            // no-token-move direct-reduction path).
            //
            // Routed through the diamond-internal resolve host so the delivery
            // — and its analytics passthrough event, which this path previously
            // dropped — lives on one facet, matching every other settlement site
            // in the #1383 chain.
            {
                (uint256 lenderExtra, uint256 newTreasury) =
                    _hostResolveLenderYieldFee(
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
                lenderHolder,
                totalInterestLike,
                lenderShare,
                treasuryShare
            );
        }
        // #3649 — the initiation fee for the added term, from the same vault,
        // within the borrower's limit. Priced before the row changes.
        _chargeExtensionFee(loan, borrowerHolder, newEndTime, maxExtensionFee);
    }

    /// @dev #1392 — resolve the lender yield-fee VPFI discount through the
    ///      diamond-internal `VPFIDiscountFacet.resolveLenderYieldFeeFor` host,
    ///      keyed on an explicit `settlingLender` (here: the current lender-NFT
    ///      holder, the party `_routeInterest` actually pays). The host also
    ///      emits the analytics passthrough, so indexers see this path's
    ///      discounts on the same facet as every other settlement site.
    ///
    ///      Short-circuits the ineligible/dark case with an INLINED eligibility
    ///      read (`consent OR Full`, no cross-facet routing), so an unstamped /
    ///      no-consent loan is a strict no-op that never routes to the host —
    ///      which also keeps this keeper-driven path from acquiring a routing
    ///      dependency on any loan that can't take a discount anyway.
    ///
    ///      Returns `(lenderExtra, newTreasury)`; add `lenderExtra` to the
    ///      lender share and replace the treasury share with `newTreasury`.
    function _hostResolveLenderYieldFee(
        uint256 loanId,
        address settlingLender,
        uint256 interestForQuote,
        uint256 treasuryShare
    ) private returns (uint256 lenderExtra, uint256 newTreasury) {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        if (
            treasuryShare == 0 ||
            !LibVPFIDiscount.lenderYieldFeeEligible(loan, settlingLender)
        ) {
            return (0, treasuryShare);
        }
        bytes memory ret = LibFacet.crossFacetCallReturn(
            abi.encodeWithSelector(
                VPFIDiscountFacet.resolveLenderYieldFeeFor.selector,
                loanId,
                settlingLender,
                interestForQuote,
                treasuryShare
            ),
            bytes4(0)
        );
        (lenderExtra, newTreasury, ) = abi.decode(ret, (uint256, uint256, uint256));
    }

    /// @dev Moves accrued interest from the borrower-NFT owner's vault
    ///      to the lender side + treasury. Factored out so
    ///      {chargeExtension} stays under viaIR's stack budget.
    ///      #1209 / #1808 — the open seller claims are paid first out of the
    ///      interest ({LibInterestLedger.paySellersFirst}); the lender-NFT
    ///      owner's vault receives the rest, recorded as paid to the holder.
    function _routeInterest(
        LibVaipakam.Loan storage loan,
        address borrowerHolder,
        address lenderHolder,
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
        LibFacet.treasuryShareOrPark(2, borrowerHolder, principalAsset, treasuryShare, LibFeeFloor.interest(interestGross, LibVaipakam.effectiveTreasuryFeeBps(loan)));
        // 3. Seller claims first, then the lender-token holder's vault, through
        //    the settlement seam (#3268) as a repayment leg with no principal.
        //    No park: the extension is consented and optional, so a refusal
        //    reverts it and the loan keeps its old terms.
        //    The lender share is paid straight into the lender-token holder's
        //    vault, created there if it has none, rather than held in the
        //    stored lender's vault for the holder's claim as every other
        //    open-loan lender payment is (#3629). That is sound ONLY while the
        //    entry (`AutoLifecycleFacet.extendLoanInPlace`) keeps all three of
        //    its checks on that holder: (1) the holder is not sanctions-flagged,
        //    (2) the wallet that manages it is on the Terms in force, and (3)
        //    the lender caps were set by the wallet that manages it now.
        //    Together they mean the holder consented and may receive (design
        //    ruling 2026-11-19). If any of the three is ever relaxed, move this
        //    share to the held path
        //    ({SettlementLegFacet.holdLenderResidentOrPark}, #3396) in the same change.
        if (lenderShare > 0) {
            (uint256 holderShare, uint256 sellersGross) = abi.decode(
                LibFacet.crossFacetCallReturn(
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
                            lenderHolder,
                            interestGross
                        )
                    ),
                    bytes4(0)
                ),
                (uint256, uint256)
            );
            if (holderShare > 0) {
                LibVaipakam.recordVaultDeposit(lenderHolder, principalAsset, holderShare);
                // Paid outright to the holder (no claim row follows), so it is
                // theirs to withdraw.
                LibDepositoryLedger.credit(lenderHolder, principalAsset, 0, holderShare);
            }
            LibInterestLedger.holderPaid(s, loan, interestGross - sellersGross);
        } else {
            // Nothing for the lender side: the ledger still records the
            // interest seam and the holder's paid figure, as before.
            (uint256 sellersGross,) = LibInterestLedger.paySellersFirst(
                s, loan, address(0), principalAsset, interestGross, 0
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
            // #4211 (S5) — the proof that the reserve part draws a lien
            // committed to this payment, consumed by the guard below.
            LibLienDraw.credit(holder, asset, fromReserve);
        }
        uint256 reserved = b == 0 ? 0 : s.borrowingPaymentReserve[b][holder];
        // The rest is the holder's other free vault balance: the depository
        // ledger (what of it they may withdraw) pays first, and a protected
        // holder may spend only its Ready balance on it (#3344).
        LibDepositoryLedger.spend(holder, asset, 0, amount - fromReserve);
        LibReadyBalance.spendViaHost(holder, asset, amount - fromReserve);
        emit ExtendChargeDrawn(loan.id, holder, asset, fromReserve, amount - fromReserve, reserved);
        // #4211 — two moves, named by where the money came from: the reserve
        // part as a reserve draw (exempt by the lien proof above), the part
        // beyond it as a holder payment, which the outflow policy's
        // holder-step guard refuses while the borrower side is newly held or
        // the account is locked. Paid wholly from the reserve, it runs.
        LibVaultOutflow.toDiamondExact(holder, asset, fromReserve, loan.id, OutflowReason.STANDING_INSTRUCTION);
        LibVaultOutflow.toDiamondExact(holder, asset, amount - fromReserve, loan.id, OutflowReason.HOLDER_PAYMENT);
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
    ) private {
        (uint256 gross, uint256 paidDays, uint256 newPaidDays) =
            LibInitiationFee.extensionFee(loan, newEndTime);
        if (newPaidDays == paidDays) return;
        uint256 fee = LibVPFIDiscount.borrowerLifDiscounted(
            holder, gross, loan.principalLiquidity == LibVaipakam.LiquidityStatus.Liquid, false
        );
        if (fee > cap) revert ExtensionFeeAboveCap(fee, cap);
        loan.lifPaidDays = uint32(newPaidDays);
        if (fee > 0) {
            _drawFromHolder(loan, holder, fee);
            // #4226 — no slices: split between the treasury and the reserve
            // like an initiation fee's remainder. #3396 — a refused fee goes
            // back into the holder's vault under a lien for the treasury
            // (source 2).
            LibFacet.treasuryShareOrPark(2, holder, loan.principalAsset, fee, LibFeeFloor.extension());
        }
        emit ExtensionFeeCharged(loan.id, holder, loan.principalAsset, fee, paidDays, newPaidDays);
    }
}
