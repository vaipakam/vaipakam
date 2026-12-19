// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibProtectedAccount} from "./LibProtectedAccount.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {LibSanctionedLock} from "./LibSanctionedLock.sol";

/// A grant is valid for one ordinary repayment and one ownership period.
/// Stored separately so upgrades never change the layout of existing loans.
library LibAutoClaim {
    struct Grant {
        address owner;
        bytes32 epoch;
    }

    bytes32 internal constant SLOT = keccak256("vaipakam.storage.AutoClaim.v1");

    /// Append-only. The storage guard records both mapping keys and value layouts.
    struct Layout {
        mapping(uint256 => mapping(bool => Grant)) grants;
    }

    function layout() private pure returns (Layout storage l) {
        bytes32 position = SLOT;
        assembly ("memory-safe") { l.slot := position }
    }

    function grant(uint256 id, bool borrower) internal view returns (Grant storage g) {
        return layout().grants[id][borrower];
    }

    function inspect(uint256 id, bool borrower) internal view returns (address owner, bytes32 epoch, bool enabled) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[id];
        owner = borrower ? loan.borrower : loan.lender;
        uint256 token = borrower ? loan.borrowerTokenId : loan.lenderTokenId;
        // Leave transferred positions, reinvestment, defaults and special settlements manual.
        if (owner == address(0) || loan.assetType != LibVaipakam.AssetType.ERC20
            || loan.collateralAssetType != LibVaipakam.AssetType.ERC20
            || (loan.status != LibVaipakam.LoanStatus.Active && loan.status != LibVaipakam.LoanStatus.Repaid)
            || (!borrower && s.intentOrigin[id].owner != address(0))
            || (borrower ? s.borrowerClaims[id].claimed : s.lenderClaims[id].claimed)
            || LibSanctionedLock.frozenClaimant(s, id, !borrower) != address(0)
            || LibPositionNFT.holderOrZero(token) != owner) return (owner, 0, false);
        LibProtectedAccount.Core memory c = LibProtectedAccount.core(owner);
        if (c.locked || c.retired || c.manager != owner || c.vault == address(0)) return (owner, 0, false);
        epoch = keccak256(abi.encode(owner, token, LibPositionNFT.transferCountOf(token), c.vault, c.lockCount));
        Grant storage g = grant(id, borrower);
        enabled = g.owner == owner && g.epoch == epoch;
    }
}
