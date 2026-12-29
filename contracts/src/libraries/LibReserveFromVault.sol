// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibBorrowing} from "./LibBorrowing.sol";
import {LibOwnSpend} from "./LibOwnSpend.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title LibReserveFromVault
 * @author Vaipakam Developer Team
 * @notice #4534 (VLT-166) — the one rule for setting part of an owner's own
 *         free vault balance aside in a borrowing's collateral reserve,
 *         instead of a wallet payment. Two steps take it: the owner's own
 *         funding (`StandingInstructionFacet.fundCollateralReserveFromVault`)
 *         and a refill under the owner's signed rule
 *         (`ReserveRefillFacet`, step 3b, VLT-168). Neither carries a copy.
 * @dev    The rule: refused while the owner's account is locked (VLT-422,
 *         VLT-423); refused, naming the loan, while any loan the borrowing
 *         counts keeps its collateral in another vault (a bought borrower
 *         position not yet consolidated), so a reserve set aside here serves
 *         only loans whose collateral lies in the same vault (VLT-158); and
 *         only what the owner could withdraw now pays, a protected account
 *         paying only from its Ready balance (`LibOwnSpend`, VLT-321,
 *         VLT-333). Nothing moves: the amount stops being the owner's own
 *         balance. The caller books the reservation.
 */
library LibReserveFromVault {
    /// @notice Take `amount` of `asset` from `owner`'s own free vault balance
    ///         for borrowing `b`'s collateral reserve, under the rule above.
    function spend(LibVaipakam.Storage storage s, uint256 b, address owner, address asset, uint256 amount)
        internal
    {
        LibProtectedAccount.requirePositionNotHeld(owner);
        requireCollateralInOwnersVault(s, b, owner);
        LibOwnSpend.spend(owner, asset, amount);
    }

    /// @notice Refuses, naming the loan, while any loan borrowing `b` counts
    ///         keeps its collateral in a vault other than `owner`'s.
    function requireCollateralInOwnersVault(LibVaipakam.Storage storage s, uint256 b, address owner)
        internal
        view
    {
        uint256[] memory loans = LibBorrowing.countedLoans(s, b);
        for (uint256 i; i < loans.length; ++i) {
            address vaultOwner = s.loans[loans[i]].borrower;
            if (vaultOwner != owner) revert IVaipakamErrors.CollateralNotInCallersVault(loans[i], vaultOwner);
        }
    }
}
