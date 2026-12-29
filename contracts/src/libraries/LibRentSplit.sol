// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibEntitlement} from "./LibEntitlement.sol";
import {LibLenderYieldFeeHost} from "./LibLenderYieldFeeHost.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";

/**
 * @title  LibRentSplit
 * @author Vaipakam Developer Team
 * @notice The one split of rent (and a rental's late fee) between the platform
 *         and the lender, with the lender's fee discount in it. Every step
 *         that pays rent asks it: the return, a payment of some days, the
 *         daily deduction, the early close, the handover to a new renter and
 *         the default.
 */
library LibRentSplit {
    /**
     * @notice Splits `rent` on `loan`. The two shares always add up to `rent`.
     * @dev    The discount is asked for the lender position's HOLDER, never for
     *         `loan.lender`: a rental is never consolidated, so after a
     *         transfer the stored lender is a past owner, while the holder is
     *         the one who claims the rent. Changes state (the discount host
     *         reports the lowered fee), so a preview states the full split.
     * @param  loan          The rental.
     * @param  rent          The rent, and any late fee, being paid now.
     * @return treasuryShare The platform's share, after the discount.
     * @return lenderShare   The lender's share, with the discount added.
     */
    function split(
        LibVaipakam.Loan storage loan,
        uint256 rent
    ) internal returns (uint256 treasuryShare, uint256 lenderShare) {
        (treasuryShare, lenderShare) = LibEntitlement.splitTreasury(loan, rent);
        uint256 extra;
        (extra, treasuryShare) = LibLenderYieldFeeHost.resolve(
            loan.id,
            LibPositionNFT.ownerOf(loan.lenderTokenId),
            rent,
            treasuryShare
        );
        lenderShare += extra;
    }
}
