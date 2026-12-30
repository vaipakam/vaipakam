// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibIntegrator
 * @author Vaipakam Developer Team
 * @notice #3682 / #3720 — the reads of the integrator registry: whether an
 *         integrator named on a loan is paid, and at what rate
 *         (`IntegratorFeeShareDesign.md` sections 3 to 6). The registry is
 *         written only by `IntegratorFacet`.
 */
library LibIntegrator {
    /// @notice Why an integrator named on a loan is paid nothing. Its share
    ///         goes to the reserve; the loan opens either way.
    enum Refusal {
        None,
        NotNamed,
        NotRegistered,
        Suspended,
        Flagged,
        BorrowerIsIntegrator,
        LenderIsIntegrator
    }

    /// @notice #4226 — the integrator slice, in basis points of the fee
    ///         charged, default resolved: the rate an entry with no rate of its
    ///         own is paid at, and the most any entry is paid at.
    function sliceBps() internal view returns (uint256) {
        LibVaipakam.FeeShareConfig storage c = LibVaipakam.storageSlot().feeShareCfg;
        return c.integratorSet ? uint256(c.integratorBps) : LibVaipakam.INTEGRATOR_SHARE_BPS_DEFAULT;
    }

    /// @notice An entry's rate: its own (0 ⇒ the slice), never above the
    ///         slice, so a slice lowered after an entry was set bounds it.
    function rateOf(LibVaipakam.IntegratorEntry storage e) internal view returns (uint256) {
        uint256 slice = sliceBps();
        return e.rateBps == 0 || e.rateBps > slice ? slice : e.rateBps;
    }

    /// @notice The rate `integrator` is paid at on a loan borrowed by
    ///         `borrower` now, or 0 with the reason it is not paid: not named,
    ///         not registered, suspended, flagged by the sanctions list (its id
    ///         or its payout account), or a borrower that is the integrator,
    ///         its payout account or one of its declared contracts.
    function rateFor(address integrator, address borrower) internal view returns (uint256, Refusal) {
        if (integrator == address(0)) return (0, Refusal.NotNamed);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.IntegratorEntry storage e = s.integrators[integrator];
        if (e.status == LibVaipakam.IntegratorStatus.None) return (0, Refusal.NotRegistered);
        if (e.status == LibVaipakam.IntegratorStatus.Suspended) return (0, Refusal.Suspended);
        if (s.integratorOfAddress[borrower] == integrator) return (0, Refusal.BorrowerIsIntegrator);
        if (LibVaipakam.isRecipientBarred(integrator) || LibVaipakam.isRecipientBarred(e.payout)) {
            return (0, Refusal.Flagged);
        }
        return (rateOf(e), Refusal.None);
    }

    /// @notice #4226 — the rate `integrator` is paid at on a loan between
    ///         `borrower` and `lender`: {rateFor}, and 0 with
    ///         `LenderIsIntegrator` when the lender is the integrator, its
    ///         payout account or one of its declared contracts. No slice
    ///         reaches a party to the loan.
    function rateForLoan(address integrator, address borrower, address lender)
        internal
        view
        returns (uint256 rateBps, Refusal refusal)
    {
        (rateBps, refusal) = rateFor(integrator, borrower);
        if (refusal == Refusal.None && LibVaipakam.storageSlot().integratorOfAddress[lender] == integrator) {
            return (0, Refusal.LenderIsIntegrator);
        }
    }

    /// @notice Record that loan `loanId` was brought by `integrator` (a
    ///         registered entry, paid or not): its public count rises once,
    ///         and its count of warned loans too when `warned` (the loan
    ///         opened with a non-empty warnings mask, #3719).
    function recordLoan(uint256 loanId, address integrator, bool warned) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.IntegratorEntry storage e = s.integrators[integrator];
        if (e.status == LibVaipakam.IntegratorStatus.None) return;
        s.loanIntegrator[loanId] = LibVaipakam.LoanIntegratorRecord({
            integrator: integrator,
            openedAt: uint64(block.timestamp),
            registration: e.registration
        });
        e.loansBrought += 1;
        // #3719 / #3713 — a loan that opened with any warning (a rate far
        // from the term average) counts on the public record.
        if (warned) e.loansWarned += 1;
    }

    /// @notice A loan reached default or liquidation: if an integrator
    ///         brought it and it opened less than
    ///         {LibVaipakam.INTEGRATOR_EARLY_DEFAULT_WINDOW} ago, that
    ///         integrator's early-default count rises once. Measured from
    ///         the opening recorded with the integrator, never from
    ///         `loan.startTime`, which an extension moves to the new term.
    function onLoanBadEnd(LibVaipakam.Loan storage loan) internal {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.LoanIntegratorRecord storage rec = s.loanIntegrator[loan.id];
        address integrator = rec.integrator;
        if (integrator == address(0)) return;
        if (block.timestamp >= uint256(rec.openedAt) + LibVaipakam.INTEGRATOR_EARLY_DEFAULT_WINDOW) return;
        LibVaipakam.IntegratorEntry storage e = s.integrators[integrator];
        // A loan opened under an earlier registration of the same address
        // belongs to that registration's record, which ended with it.
        if (e.status != LibVaipakam.IntegratorStatus.None && e.registration == rec.registration) {
            e.loansEarlyDefaulted += 1;
        }
    }
}
