// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProofBase} from "./ProofBase.sol";
import {ProofLedgerVault, ProofBalanceToken} from "./ProofMocks.sol";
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
 *           increment), on either loan, with any amount, keeps it. So one
 *           loan's change never moves another loan's share of the figure.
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
 *         leg, and NFT collateral.
 */
contract VaultLienProof is ProofBase {
    /// @dev The borrower, chosen by the solver (non-zero), for the same
    ///      reason as the loan ids below: a constant key is folded into a
    ///      constant slot halmos cannot track, which left the vault lookup
    ///      reading as "no vault" and the payout check passing vacuously
    ///      (its mutation caught that).
    address internal BORROWER;
    /// @dev The two loans' ids, chosen by the solver (distinct, non-zero).
    ///      Symbolic on purpose: with constant ids the compiler folds the
    ///      mapping slots into constants, which halmos 0.3.3 cannot map
    ///      back to their mapping, and it then loses a row across the
    ///      vault's call (a forge replay of the false counterexample passes).
    uint256 internal L1;
    uint256 internal L2;

    ProofLedgerVault internal vault;
    ProofBalanceToken internal token;

    function setUp() public {
        vault = new ProofLedgerVault();
        token = new ProofBalanceToken();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
    }

    /// @dev Takes the solver's two loan ids and sets up both loans.
    function _loans(address borrower, uint256 id1, uint256 id2) internal {
        vm.assume(borrower != address(0));
        BORROWER = borrower;
        LibVaipakam.storageSlot().userVaipakamVaults[borrower] = address(vault);
        vm.assume(id1 != 0 && id2 != 0 && id1 != id2);
        L1 = id1;
        L2 = id2;
        _loanTemplate(id1);
        _loanTemplate(id2);
    }

    function _loanTemplate(uint256 id) internal {
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[id];
        loan.id = id;
        loan.borrower = BORROWER;
        loan.assetType = LibVaipakam.AssetType.ERC20;
        loan.collateralAssetType = LibVaipakam.AssetType.ERC20;
        loan.collateralAsset = address(token);
    }

    function _live(uint256 id) internal view returns (uint256) {
        LibVaipakam.Encumbrance storage lien = LibVaipakam.storageSlot().loanCollateralLien[id];
        return (lien.released || lien.user == address(0)) ? 0 : lien.amount;
    }

    function _liened() internal view returns (uint256) {
        return vault.fig(1, address(token), 0);
    }

    /// @dev Arbitrary prior state of one loan's lien row: none, live, or
    ///      released (a released row's amount is zero, as release writes).
    function _setRow(uint256 id, uint8 kind, uint256 amount) internal {
        LibVaipakam.Encumbrance storage lien = LibVaipakam.storageSlot().loanCollateralLien[id];
        if (kind == 0) return;
        lien.user = BORROWER;
        lien.asset = address(token);
        lien.tokenId = 0;
        lien.assetType = LibVaipakam.AssetType.ERC20;
        lien.released = kind != 1;
        lien.amount = kind == 1 ? amount : 0;
    }

    /// @dev Prior state satisfying the ledger equality, with `other` booked
    ///      by liens outside these two loans and a pledged total covering
    ///      the live rows.
    function _prior(uint8 k1, uint256 a1, uint8 k2, uint256 a2, uint256 other, uint256 pledgedExtra) internal {
        uint256 l1 = k1 == 1 ? a1 : 0;
        uint256 l2 = k2 == 1 ? a2 : 0;
        LibVaipakam.storageSlot().collateralPledged[address(token)] = l1 + l2 + pledgedExtra;
        _setRow(L1, k1, a1);
        _setRow(L2, k2, a2);
        vault.setFigure(1, address(token), 0, other + l1 + l2);
    }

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
