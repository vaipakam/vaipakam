// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanClock} from "./LibLoanClock.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {ILastSale} from "../interfaces/ILastSale.sol";

/**
 * @title  LibRepayWindow
 * @author Vaipakam Developer Team
 * @notice The ONE rule for whether an Active loan may still be repaid. The
 *         repayments (`RepayFacet`, from a wallet, a vault or a reserve) act on
 *         it, and their previews report it.
 *
 *         A loan of tokens can be repaid IN FULL until a default or another
 *         close has gone through (PLT-041), also after its grace period: a
 *         default can start at any moment then, and whichever lands first
 *         counts. A rental is repaid up to its effective grace end.
 *
 *         IN PART every loan is repaid up to its effective grace end. One
 *         exception: a loan priced at opening can't default while an asset has
 *         no price a close-out may use, nor while its last sale runs (#3640),
 *         and while it waits it takes part repayments too, until its
 *         collateral has left.
 */
library LibRepayWindow {
    /// @notice Whether the Active `loan` can no longer be repaid in full now.
    function closedInFull(LibVaipakam.Loan storage loan) internal view returns (bool) {
        return loan.assetType != LibVaipakam.AssetType.ERC20 && LibLoanClock.pastGrace(loan);
    }

    /// @notice Whether the Active `loan` can no longer be repaid in part now.
    /// @dev    The prices are asked only after the grace end, so a repayment
    ///         in time depends on none. Reverts `PriceReadOutOfGas` rather
    ///         than answer when the call holds too little gas to read them.
    function closedInPart(LibVaipakam.Loan storage loan) internal view returns (bool) {
        if (!LibLoanClock.pastGrace(loan)) return false;
        return !LibVaipakam.loanPriced(loan) || !ILastSale(address(this)).waitsForPrice(loan.id);
    }
}
