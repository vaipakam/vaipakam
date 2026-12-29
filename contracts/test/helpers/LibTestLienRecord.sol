// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VmSafe} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {MetricsFacet} from "../../src/facets/MetricsFacet.sol";
import {LibVaultLienTypes as LT} from "../../src/vault/LibVaultLienTypes.sol";
import {LibTestBasketLien} from "./LibTestBasketLien.sol";

/// @notice #3379 B3, the lien record rule: the borrower's vault keeps its own
///         record of the loan its collateral is pledged for, and that record
///         says what the loan says after EVERY step. A flow suite calls
///         `follows` after the step under test; the invariant suite calls it
///         for every open loan.
library LibTestLienRecord {
    VmSafe private constant VM = VmSafe(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice The row in the vault that holds `loanId`'s collateral lien.
    function row(address diamond, uint256 loanId) internal returns (LT.Lien memory) {
        address who = MetricsFacet(diamond).getLoanCollateralLien(loanId).user;
        return LibTestBasketLien.row(diamond, who, LT.COLLATERAL, loanId);
    }

    /// @notice Assert the vault's record of an open single-collateral loan
    ///         agrees with the loan, and returns it.
    function follows(address diamond, uint256 loanId) internal returns (LT.Lien memory r) {
        LibVaipakam.Loan memory l = LoanFacet(diamond).getLoanDetails(loanId);
        LibVaipakam.Encumbrance memory e = MetricsFacet(diamond).getLoanCollateralLien(loanId);
        VM.assertEq(e.user, l.borrower, "lien record: held in the borrower side's vault");
        r = _loanTerms(diamond, loanId, l);
        VM.assertEq(r.asset, l.collateralAsset, "lien record: collateral asset");
        VM.assertEq(r.amount, e.amount, "lien record: amount pledged");
    }

    /// @notice The same for a basket loan, whose legs are the vault's own list.
    function followsBasket(address diamond, uint256 loanId) internal returns (LT.Lien memory r) {
        r = _loanTerms(diamond, loanId, LoanFacet(diamond).getLoanDetails(loanId));
    }

    function _loanTerms(address diamond, uint256 loanId, LibVaipakam.Loan memory l)
        private
        returns (LT.Lien memory r)
    {
        r = LibTestBasketLien.row(diamond, l.borrower, LT.COLLATERAL, loanId);
        VM.assertEq(r.class_, LT.COLLATERAL, "lien record: stands");
        VM.assertTrue(r.termsFrom != LT.TERMS_NONE, "lien record: terms recorded");
        VM.assertEq(r.principalOwed, l.principal, "lien record: principal owed");
        VM.assertEq(r.ownToken, l.borrowerTokenId, "lien record: borrower position");
        VM.assertEq(r.otherToken, l.lenderTokenId, "lien record: lender position");
        VM.assertGe(r.highestRateBps, l.interestRateBps, "lien record: rate within the ceiling");
        VM.assertEq(r.termSecs, l.durationDays * 1 days, "lien record: term");
        VM.assertEq(r.earliestTake, uint256(l.startTime) + l.durationDays * 1 days, "lien record: no take before the loan is due");
    }
}
