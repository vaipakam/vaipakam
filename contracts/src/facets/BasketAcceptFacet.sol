// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibBasketAcceptTerms} from "../libraries/LibBasketAcceptTerms.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {LibBasketFill} from "../libraries/LibBasketFill.sol";

/**
 * @title  BasketAcceptFacet
 * @author Vaipakam Developer Team
 * @notice Accept a basket offer (#4537): the one entry through which an offer
 *         holding two or three collateral legs opens a loan by direct accept.
 *         Every other accept route refuses a basket offer by name
 *         (`BasketOfferNeedsBasketAccept`).
 * @dev    The fill is {LibBasketFill.fill}: the acceptor's EIP-712 basket
 *         acceptance (the same terms, domain and nonce space as a single
 *         acceptance, plus the legs as a typed array the wallet shows) is
 *         verified and bound, exactly the signed legs are staged, one price
 *         per asset is warmed, then the ordinary accept
 *         ({OfferAcceptFacet.acceptStoredInternal}), so the fee charge,
 *         delivery, screening, position tokens and loan creation are the
 *         single loan's own; only the collateral steps branch, on the stored
 *         offer's leg record ({BasketLoanFacet}).
 *
 *         **Refreshed together with OfferAcceptFacet, OfferAcceptTermsFacet,
 *         BasketLoanFacet, LoanFacet and LoanOpenRecordFacet.**
 */
contract BasketAcceptFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /**
     * @notice Accept basket offer `offerId` with the legs in `basket`.
     * @param offerId   The stored basket offer.
     * @param basket    The caller's signed basket acceptance: every term a
     *                  single acceptance binds (each single-collateral field
     *                  zero, the single bound included) and the caller's side
     *                  of the basket. Accepting a lender's offer, the caller
     *                  borrows: any two or all three of the named assets with
     *                  the amount pledged from the caller's wallet, cap 0, and
     *                  the lowest liquidation line it accepts per leg (#4475,
     *                  0 = any). Accepting a borrower's offer, the caller
     *                  lends: the offer's legs restated in order, each with
     *                  the caller's cap (0 = the tier's cap alone, at most
     *                  10000) and line bound 0. Buying a listed loan, the
     *                  caller restates the loan's legs in order, each with
     *                  the least amount it accepts and the highest opening
     *                  cap it accepts (0 admits none, so it is refused).
     * @param signature ECDSA / ERC-1271 signature over `basket`, by the caller.
     * @return loanId   The loan opened.
     */
    function acceptBasketOffer(
        uint256 offerId,
        LibBasketAcceptTerms.BasketAcceptTerms calldata basket,
        bytes calldata signature
    ) external nonReentrant whenNotPaused returns (uint256 loanId) {
        loanId = LibBasketFill.fill(offerId, keccak256(abi.encode(offerId)), basket, signature, msg.sender);
    }
}
