// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ProofBase} from "./ProofBase.sol";
import {ProofLedgerVault, ProofBalanceToken} from "./ProofMocks.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibVaultLienTypes} from "../../src/vault/LibVaultLienTypes.sol";

/**
 * @title  LienProofBase — the two-loan lien set-up shared by the lien proofs
 * @notice One borrower's vault holding the collateral of two loans in one
 *         ERC-20, with each loan's lien row in any prior state. Used by
 *         VaultLienProof (rule 1) and BorrowerClaimLienProof (rule 2, the
 *         claim half).
 */
abstract contract LienProofBase is ProofBase {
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
    }

    /// @dev Stands in for `CollateralLienFacet.stateCollateralTerms`, which a
    ///      new lien self-calls to state its loan's terms to the vault. The
    ///      terms move no amount, so nothing is done; without this entry the
    ///      self-call, and so every lien opening, would be refused.
    function stateCollateralTerms(uint256) external {}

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

    /// @dev The amount the vault's own row holds for loan `id`'s collateral.
    function _vaultRow(uint256 id) internal view returns (uint256 amount) {
        (,, amount,) = vault.rows(LibVaultLienTypes.COLLATERAL, id);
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
        if (kind == 1) vault.setRow(LibVaultLienTypes.COLLATERAL, id, address(token), 0, amount);
    }

    /// @dev Prior state satisfying the ledger equality, with `other` booked
    ///      by liens outside these two loans, a pledged total covering the
    ///      live rows, and the vault's own row for each loan holding what the
    ///      loan's live lien says.
    function _prior(uint8 k1, uint256 a1, uint8 k2, uint256 a2, uint256 other, uint256 pledgedExtra) internal {
        uint256 l1 = k1 == 1 ? a1 : 0;
        uint256 l2 = k2 == 1 ? a2 : 0;
        LibVaipakam.storageSlot().collateralPledged[address(token)] = l1 + l2 + pledgedExtra;
        _setRow(L1, k1, a1);
        _setRow(L2, k2, a2);
        vault.setFigure(1, address(token), 0, other + l1 + l2);
    }
}
