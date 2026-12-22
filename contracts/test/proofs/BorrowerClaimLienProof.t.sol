// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LienProofBase} from "./LienProofBase.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibEncumbrance} from "../../src/libraries/LibEncumbrance.sol";

/**
 * @title  BorrowerClaimLienProof — rule 2 of #4188 (the claim half)
 * @notice Across a loan's life the borrower claim pays at most the
 *         collateral lien it stood on, the lien is released once, and a
 *         released lien arms no claim.
 *
 *         What replaced the once-only property. "No claim row is paid
 *         twice" does NOT hold as a property of the claim row: three steps
 *         (the backstop absorb and the defaulted fold in ClaimFacet, the
 *         fallback custody's defaulted fold) write `claimed = false` again
 *         on a borrower row after a terminal, re-arming it from the loan's
 *         live collateral lien. The bound on what a borrower claim pays is
 *         therefore the lien, and this proof holds the lien half. Giving the
 *         claim row one writer is refactor work.
 *
 *         Three parts, each over the real `LibEncumbrance`:
 *         - RELEASE ONCE: releasing a loan's lien takes exactly that loan's
 *           live amount off the vault's liened figure and the pledged
 *           total, leaves the other loan's lien as it was, and marks the
 *           row released with amount zero. After that, a second release or
 *           a decrement changes nothing: no figure, no total, no row field.
 *         - RELEASED ARMS NOTHING: a released row reads zero both ways a
 *           claim step can read it (`released ? 0 : amount`, and `amount`
 *           alone), so the re-arm rule computes nothing to arm. That every
 *           re-arm site uses that rule, guarded by `> 0`, and sets the
 *           claim's amount to it is held by a static check in
 *           `run-proofs.sh`.
 *         - PAYS AT MOST ITS LIEN: the release check shows that after the
 *           claim's release the vault's liened figure is exactly the other
 *           loan's lien plus the liens outside these loans. VaultLienProof's
 *           payout check holds for ANY liened figure, so a payout the free
 *           balance admits leaves those liens covered: a claim cannot reach
 *           collateral another lien holds. (The two are composed by that
 *           argument, not in one check: run together, the solver times out.)
 *
 *         Bounds: two loans on one borrower's vault and one ERC-20
 *         collateral asset; any amounts; the vault's record is modelled by
 *         `ProofLedgerVault`, which applies the real ledger code's rule.
 *
 *         NOT proven here: the claim AMOUNTS the whole-row writers set
 *         (repay, preclose, swap-to-repay, liquidation, sale settlement)
 *         and the two fallback steps that set the borrower row from the
 *         fallback snapshot; those amounts are held by the tests. A lien
 *         backing a parked lender leg (its release is the lender side's),
 *         an increment re-creating a released lien (the fallback entry
 *         liening again, which is a new lien), and NFT collateral.
 */
contract BorrowerClaimLienProof is LienProofBase {
    function _row(uint256 id) internal view returns (LibVaipakam.Encumbrance storage) {
        return LibVaipakam.storageSlot().loanCollateralLien[id];
    }

    function _pledged() internal view returns (uint256) {
        return LibVaipakam.storageSlot().collateralPledged[address(token)];
    }

    /// @notice RELEASE ONCE and RELEASED ARMS NOTHING.
    function check_releaseFreesOnce(
        address borrower,
        uint256 id1,
        uint256 id2,
        uint8 k1,
        uint256 a1,
        uint8 k2,
        uint256 a2,
        uint256 other,
        uint256 pledgedExtra,
        bool decrementAfter,
        uint256 amount
    ) public {
        vm.assume(k1 <= 2 && k2 <= 2);
        _loans(borrower, id1, id2);
        _prior(k1, a1, k2, a2, other, pledgedExtra);
        uint256 live1 = _live(L1);
        uint256 live2 = _live(L2);
        uint256 pledgedBefore = _pledged();

        LibEncumbrance.releaseCollateralLien(L1);

        // Exactly this loan's live amount is freed, once.
        assert(_liened() == other + live2);
        assert(_pledged() == pledgedBefore - live1);
        assert(_live(L2) == live2);
        // A released row reads zero whichever way a claim step reads it.
        LibVaipakam.Encumbrance storage row = _row(L1);
        if (k1 != 0) {
            assert(row.released);
            assert(row.amount == 0);
        }
        assert((row.released ? 0 : row.amount) == 0);

        uint256 liened = _liened();
        uint256 pledged = _pledged();
        bool released = row.released;
        address user = row.user;

        if (decrementAfter) LibEncumbrance.decrementCollateralLien(L1, amount);
        else LibEncumbrance.releaseCollateralLien(L1);

        // A second release, or a decrement, of a released lien moves nothing.
        assert(_liened() == liened);
        assert(_pledged() == pledged);
        assert(row.released == released);
        assert(row.amount == 0);
        assert(row.user == user);
        assert(_live(L2) == live2);
    }

    /// @dev REACH: a live lien with an amount can be released, and a second
    ///      release and a decrement after it return. As in VaultLienProof,
    ///      `run-proofs.sh` requires a counterexample from each of these, so
    ///      the check above cannot pass because every release was refused.
    function _reach(address borrower, uint256 id1, uint256 id2, uint256 held, bool decrementAfter) private {
        vm.assume(held != 0);
        _loans(borrower, id1, id2);
        _prior(1, held, 1, 7, 5, 0);
        LibEncumbrance.releaseCollateralLien(L1);
        if (decrementAfter) LibEncumbrance.decrementCollateralLien(L1, held);
        else LibEncumbrance.releaseCollateralLien(L1);
        if (_liened() == 12 && _pledged() == 7) assert(false);
    }

    function reach_releaseTwice(address borrower, uint256 id1, uint256 id2, uint256 held) public {
        _reach(borrower, id1, id2, held, false);
    }

    function reach_releaseThenDecrement(address borrower, uint256 id1, uint256 id2, uint256 held) public {
        _reach(borrower, id1, id2, held, true);
    }
}
