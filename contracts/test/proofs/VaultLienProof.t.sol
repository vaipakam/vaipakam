// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LienProofBase} from "./LienProofBase.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibEncumbrance} from "../../src/libraries/LibEncumbrance.sol";

/**
 * @title  VaultLienProof — rule 1 of #4188
 * @notice A vault pays out for a loan at most what it holds for that loan:
 *         money under a loan's collateral lien never leaves the vault until
 *         that loan's own lien is lowered or released, and lowering or
 *         releasing one loan's lien frees only that loan's amount.
 *
 *         Two parts:
 *         - LEDGER (induction): the vault record's liened figure equals the
 *           liens booked outside these loans plus each loan's live lien
 *           row. From any state where that holds, each of the four lien
 *           entries of `LibEncumbrance` (create, release, decrement,
 *           increment), on either loan, with any amount, keeps it, and keeps
 *           the vault's own row for each loan equal to that loan's live lien.
 *           So one loan's change never moves another loan's share of the
 *           figure.
 *         - PAYOUT: under that equality, any amount within
 *           `LibEncumbrance.vaultFree` (THE free-balance rule the outflow
 *           policy's lien guard applies to every outflow but a listing's
 *           move into its own escrow, which stays under its lien) is within
 *           the vault's token balance, and paying it leaves every live lien
 *           still covered by what the vault holds.
 *
 *         Bounds: two loans on one borrower's vault and one ERC-20
 *         collateral asset; any amounts; the vault's record is modelled by
 *         `ProofLedgerVault`, which applies the real ledger code's rule.
 *
 *         NOT proven here: that every outflow path calls the lien guard
 *         (`VaultOutflowFacet._outflow` does; that routing is held by the
 *         outflow tests and `check-raw-payouts.mjs`), the consolidation
 *         re-key of a lien to another vault, a lien backing a parked lender
 *         leg, NFT collateral and a basket loan's lien.
 *
 *         NOT MODELLED: the loan's terms. A new lien also states its loan's
 *         terms to the vault (`stateCollateralTerms`, then the vault's
 *         `setCollateralTerms`). Here that self-call lands on an empty entry
 *         (`LienProofBase`), because the terms move no amount and this
 *         version of halmos does not carry storage into a self-call. That
 *         the terms are stated, stated correctly and stated once is held by
 *         `test/VaultLienRowsTest.t.sol`
 *         (`test_acceptRow_recordsTheSignedLoanOnce`,
 *         `test_heldAccept_signsTheLoanTermsOnTheRow`,
 *         `test_statedRow_takesTheDiamondsTermsBounded`,
 *         `test_stateTermsSelector_pinnedToItsHost`).
 */
contract VaultLienProof is LienProofBase {
    /// @dev One lien entry. A refusal reverts, which ends that path: the
    ///      check asserts over the entries that succeed. (Called directly:
    ///      halmos 0.3.3 does not carry the caller's storage into a call to
    ///      the test contract itself.)
    function _lienStep(uint8 op, bool second, uint256 amount) internal {
        uint256 id = second ? L2 : L1;
        if (op == 0) {
            LibVaipakam.storageSlot().loans[id].collateralAmount = amount;
            LibEncumbrance.createCollateralLien(id, LibVaipakam.storageSlot().loans[id]);
        } else if (op == 1) {
            LibEncumbrance.releaseCollateralLien(id);
        } else if (op == 2) {
            LibEncumbrance.decrementCollateralLien(id, amount);
        } else {
            LibEncumbrance.incrementCollateralLien(id, amount);
        }
    }

    /// @notice LEDGER, induction step: every lien entry keeps the vault's
    ///         liened figure equal to the other liens plus each loan's own,
    ///         and leaves the other loan's row untouched. (An entry that
    ///         reverts changes nothing.)
    function check_lienEntriesKeepLedger(
        address borrower,
        uint256 id1,
        uint256 id2,
        uint8 k1,
        uint256 a1,
        uint8 k2,
        uint256 a2,
        uint256 other,
        uint256 pledgedExtra,
        uint8 op,
        bool second,
        uint256 amount
    ) public {
        vm.assume(k1 <= 2 && k2 <= 2);
        _loans(borrower, id1, id2);
        _prior(k1, a1, k2, a2, other, pledgedExtra);
        uint256 untouched = second ? _live(L1) : _live(L2);
        _lienStep(op, second, amount);
        uint256 live1 = _live(L1);
        uint256 live2 = _live(L2);
        assert((second ? live1 : live2) == untouched);
        assert(_liened() == other + live1 + live2);
        assert(_vaultRow(L1) == live1);
        assert(_vaultRow(L2) == live2);
    }

    /// @dev REACH: each lien entry can succeed with an amount. The ledger
    ///      check asserts only over the paths that succeed, so if every path
    ///      were refused (a vault call the stand-in does not answer, a
    ///      self-call with no entry here) it would pass having checked
    ///      nothing. Each function below ends in `assert(false)`, reached only
    ///      when the entry returned and the liened figure moved by the amount;
    ///      `run-proofs.sh` requires a counterexample from every one of them.
    function _reach(address borrower, uint256 id1, uint256 id2, uint8 k1, uint256 a1, uint8 op, uint256 amount)
        private
    {
        vm.assume(amount != 0);
        _loans(borrower, id1, id2);
        _prior(k1, a1, 1, 7, 5, 0);
        uint256 before = _live(L1);
        _lienStep(op, false, amount);
        uint256 live = _live(L1);
        if (live != before && _liened() == 12 + live) assert(false);
    }

    function reach_createLien(address borrower, uint256 id1, uint256 id2, uint256 amount) public {
        _reach(borrower, id1, id2, 0, 0, 0, amount);
    }

    function reach_createLienAfterRelease(address borrower, uint256 id1, uint256 id2, uint256 amount) public {
        _reach(borrower, id1, id2, 2, 0, 0, amount);
    }

    function reach_releaseLien(address borrower, uint256 id1, uint256 id2, uint256 held) public {
        _reach(borrower, id1, id2, 1, held, 1, 1);
    }

    function reach_decrementLien(address borrower, uint256 id1, uint256 id2, uint256 held, uint256 amount) public {
        _reach(borrower, id1, id2, 1, held, 2, amount);
    }

    function reach_incrementLien(address borrower, uint256 id1, uint256 id2, uint256 held, uint256 amount) public {
        vm.assume(held != 0);
        _reach(borrower, id1, id2, 1, held, 3, amount);
    }

    function reach_incrementReleasedLien(address borrower, uint256 id1, uint256 id2, uint256 amount) public {
        _reach(borrower, id1, id2, 2, 0, 3, amount);
    }

    /// @notice PAYOUT: an amount within the free balance is within the
    ///         vault's token balance and comes only out of value above the
    ///         liens: a vault holding at least its liened figure still holds
    ///         it after paying, and a vault holding less pays nothing. The
    ///         liened figure is any value here; the LEDGER check above is
    ///         what ties it to each loan's own lien.
    function check_freePayoutLeavesLiensCovered(
        address borrower,
        uint256 liened,
        uint256 tracked,
        uint256 heldBack,
        uint256 raw,
        uint256 amount
    ) public {
        vm.assume(borrower != address(0));
        LibVaipakam.storageSlot().userVaipakamVaults[borrower] = address(vault);
        vault.setFigure(0, address(token), 0, tracked);
        vault.setFigure(1, address(token), 0, liened);
        vault.setFigure(2, address(token), 0, heldBack);
        token.setBalance(address(vault), raw);
        uint256 free = LibEncumbrance.vaultFree(borrower, true, address(token), 0);
        vm.assume(amount <= free);
        assert(amount <= raw);
        uint256 holds = raw < tracked ? raw : tracked;
        if (holds >= liened) {
            assert(holds - amount >= liened);
        } else {
            assert(amount == 0);
        }
    }
}
