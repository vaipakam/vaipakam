// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProofBase} from "./ProofBase.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibLifecycle} from "../../src/libraries/LibLifecycle.sol";

/**
 * @title  LoanCloseOnceProof — rule 2 of #4188 (the loan half)
 * @notice A loan closes once: once its status is closed (Repaid, Defaulted,
 *         InternalMatched or Settled) no status change returns it to an open
 *         status (Active or FallbackPending), a closed loan moves only to
 *         Settled, and Settled is final.
 *
 *         `LibLifecycle` is the only writer of `loan.status` in `src/`
 *         (`run-proofs.sh` checks that with a grep, and that
 *         `LibLifecycle.initialize`, which writes Active, is called only
 *         from `LoanFacet` on a newly numbered loan). So proving each of its
 *         four transition entries, from any status, with any arguments, is
 *         a proof over every status change the contracts can make: an
 *         induction whose step is one transition. The multi-step check
 *         below runs three transitions in a row as a direct check of the
 *         same claim over a sequence.
 *
 *         Bounds: one loan; the sequence check is three steps (the
 *         induction covers any length).
 *
 *         NOT proven here: that no CLAIM row is paid twice. Claim rows can
 *         be written again after a terminal (the backstop absorb, the
 *         defaulted fold and the fallback custody each re-arm a borrower
 *         row from the live collateral lien), so the bound on what a claim
 *         can pay is the vault's lien (rule 1), not a once-only flag. See
 *         docs/procedures/Proofs.md.
 */
contract LoanCloseOnceProof is ProofBase {
    /// @dev The loan's id, chosen by the solver: a constant id lets the
    ///      compiler fold the mapping slot, which halmos 0.3.3 cannot map
    ///      back to its mapping.
    uint256 internal LOAN;

    function _loan() internal view returns (LibVaipakam.Loan storage) {
        return LibVaipakam.storageSlot().loans[LOAN];
    }

    function _isClosed(LibVaipakam.LoanStatus st) internal pure returns (bool) {
        return st == LibVaipakam.LoanStatus.Repaid || st == LibVaipakam.LoanStatus.Defaulted
            || st == LibVaipakam.LoanStatus.InternalMatched || st == LibVaipakam.LoanStatus.Settled;
    }

    /// @dev One transition through any of the four entries. A refused edge
    ///      reverts, which ends that path: the checks below assert over the
    ///      transitions that succeed. (Called directly, not as a self-call:
    ///      halmos 0.3.3 does not carry the caller's storage into a call to
    ///      the test contract itself, which made a self-call version pass
    ///      without checking anything.)
    function _step(uint8 entry, uint8 expectedFrom, uint8 to, bool counted) internal {
        vm.assume(expectedFrom <= 5 && to <= 5);
        LibVaipakam.Loan storage loan = _loan();
        LibVaipakam.LoanStatus e = LibVaipakam.LoanStatus(expectedFrom);
        LibVaipakam.LoanStatus t = LibVaipakam.LoanStatus(to);
        if (entry == 0) LibLifecycle.transition(loan, e, t);
        else if (entry == 1) LibLifecycle.transitionInternalVehicle(loan, e, t);
        else if (entry == 2) LibLifecycle.transitionLegacyVehicle(loan, e, t, counted);
        else LibLifecycle.transitionFromAny(loan, t);
    }

    /// @notice Induction step: from a closed status, a transition that
    ///         succeeds leads only to Settled, and none succeeds from Settled.
    function check_closedStaysClosed(uint256 id, uint8 from, uint8 entry, uint8 expectedFrom, uint8 to, bool counted) public {
        vm.assume(from <= 5);
        LibVaipakam.LoanStatus f = LibVaipakam.LoanStatus(from);
        vm.assume(_isClosed(f));
        vm.assume(id != 0);
        LOAN = id;
        _loan().id = LOAN;
        _loan().status = f;
        _step(entry, expectedFrom, to, counted);
        assert(f != LibVaipakam.LoanStatus.Settled);
        assert(_loan().status == LibVaipakam.LoanStatus.Settled);
    }

    /// @notice A sequence: a loan that has closed once is never open again
    ///         over up to three further transitions that succeed, whatever
    ///         they are (each step may be taken or skipped, so a sequence
    ///         that stops at Settled is still checked).
    function check_closedOverSequence(
        uint256 id,
        uint8 from,
        uint8[3] memory entries,
        uint8[3] memory expected,
        uint8[3] memory tos,
        bool[3] memory take,
        bool counted
    ) public {
        vm.assume(from <= 5);
        LibVaipakam.LoanStatus f = LibVaipakam.LoanStatus(from);
        vm.assume(_isClosed(f));
        vm.assume(id != 0);
        LOAN = id;
        _loan().id = LOAN;
        _loan().status = f;
        for (uint256 i = 0; i < 3; i++) {
            if (take[i]) _step(entries[i], expected[i], tos[i], counted);
            assert(_isClosed(_loan().status));
        }
    }
}
