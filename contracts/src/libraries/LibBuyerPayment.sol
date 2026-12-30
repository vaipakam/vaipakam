// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibDelivery} from "./LibDelivery.sol";

/**
 * @title  LibBuyerPayment
 * @author Vaipakam Developer Team
 * @notice The one way a buyer of a loan's collateral pays for it: a caller of
 *         the discounted liquidation, of the last sale or of the grace-period
 *         NFT sale. It takes the whole payment and leaves a record of it for
 *         the rest of the transaction, keyed by the loan.
 *
 *         The vault policy (`VaultOutflowFacet`) reads the record when the
 *         collateral leaves for the buyer: paid for, the movement is an
 *         exchange and is not counted in the room all vaults share; without a
 *         record it is counted like any payment that leaves the platform
 *         (VLT-720). The class of a movement alone never says that it was
 *         paid for.
 * @dev    A record is a mark, not a permission: it is not used up, because
 *         one payment can buy several assets, and it does not name the
 *         receiver, because a buyer may name another recipient. A loan is
 *         bought once, so a record can't serve a second purchase.
 */
library LibBuyerPayment {
    /// @notice A buyer's payment for a loan's collateral arrived in full.
    /// @param loanId The loan whose collateral it buys.
    /// @param payer  The wallet it was taken from.
    /// @param asset  The loan's lending asset.
    /// @param amount What arrived, exactly what was asked.
    /// @custom:event-category informational/analytics
    event BuyerPaymentReceived(uint256 indexed loanId, address indexed payer, address indexed asset, uint256 amount);

    bytes32 private constant PAID = keccak256("vaipakam.buyerpayment.paid");

    /// @notice Take `amount` of `asset` from `payer` into the Diamond for loan
    ///         `loanId`'s collateral and record it. Refused by name unless all
    ///         of it arrived ({LibDelivery.pullExact}). A payment of nothing
    ///         leaves no record.
    function take(uint256 loanId, address asset, address payer, uint256 amount) internal {
        LibDelivery.pullExact(asset, payer, address(this), amount);
        if (amount == 0) return;
        bytes32 key = _key(loanId);
        assembly ("memory-safe") {
            tstore(key, 1)
        }
        emit BuyerPaymentReceived(loanId, payer, asset, amount);
    }

    /// @notice Whether a buyer paid for loan `loanId`'s collateral earlier in
    ///         this transaction.
    function made(uint256 loanId) internal view returns (bool paid) {
        bytes32 key = _key(loanId);
        assembly ("memory-safe") {
            paid := tload(key)
        }
    }

    function _key(uint256 loanId) private pure returns (bytes32) {
        return keccak256(abi.encode(PAID, loanId));
    }
}
