// src/libraries/LibBorrowerCollateralClaim.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title  LibBorrowerCollateralClaim
 * @author Vaipakam Developer Team
 * @notice What a loan that ended Defaulted still owes its borrower side in
 *         collateral, and the claim row that says so. The lender's claim and
 *         the dated finish of a fallback both record it, by this one rule.
 *
 * @dev    The collateral lien is the figure's source: after the lender side
 *         and the treasury took their slices, what the lien still holds in
 *         the stored borrower's vault is the borrower side's (the fallback
 *         split's rest and any top-up). It is that only while all of these
 *         hold, and {owed} is zero otherwise:
 *         - the lien stands (a released row is a record, not a holding);
 *         - it holds an ERC-20. A token the lien names is the whole lot, and
 *           a default hands the whole lot to the lender;
 *         - it does not back a waiting lender part. When a token refuses an
 *           in-kind default, the whole collateral waits under this same lien
 *           for the LENDER side (`parkedLenderLeg.collateralLien`), and no
 *           part of it is the borrower's.
 */
library LibBorrowerCollateralClaim {
    /// @notice The ERC-20 collateral the loan's lien holds for the borrower
    ///         side. Asked only of a loan that ended Defaulted.
    function owed(uint256 loanId) internal view returns (uint256) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Encumbrance storage lien = s.loanCollateralLien[loanId];
        if (lien.released || lien.assetType != LibVaipakam.AssetType.ERC20) return 0;
        if (s.parkedLenderLeg[loanId].collateralLien) return 0;
        return lien.amount;
    }

    /// @notice Record {owed} as the borrower position's claim. Nothing is
    ///         written when nothing is owed, or when the row already carries
    ///         a claim in another asset. The caller registers both holders'
    ///         confirmed freezes in the same transaction (its `terminalize`, or
    ///         the claim's own record of both).
    /// @return amount What was recorded, 0 when nothing was.
    function record(uint256 loanId) internal returns (uint256 amount) {
        amount = owed(loanId);
        if (amount == 0) return 0;
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address asset = LibLoanCollateral.asset(s.loans[loanId]);
        LibVaipakam.ClaimInfo storage claim = s.borrowerClaims[loanId];
        if (claim.amount != 0 && claim.asset != asset) return 0;
        claim.asset = asset;
        claim.amount = amount;
        claim.assetType = LibVaipakam.AssetType.ERC20;
        claim.tokenId = 0;
        claim.quantity = 0;
        claim.claimed = false;
    }
}
