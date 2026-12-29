// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibSignedOffer} from "../libraries/LibSignedOffer.sol";
import {LibBasketSignedOffer} from "../libraries/LibBasketSignedOffer.sol";
import {LibBasketAcceptTerms} from "../libraries/LibBasketAcceptTerms.sol";
import {LibBasketFill} from "../libraries/LibBasketFill.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {BasketOfferFacet} from "./BasketOfferFacet.sol";
import {OfferMaterializeFacet} from "./OfferMaterializeFacet.sol";
import {SignedOfferFacet} from "./SignedOfferFacet.sol";

/**
 * @title  BasketSignedOfferFacet
 * @author Vaipakam Developer Team
 * @notice A lender's basket offer agreed off the book (#4537 A3c): the
 *         lender signs one order ({LibBasketSignedOffer}) naming the loan's
 *         terms and the two or three assets it accepts, each with its cap; a
 *         borrower fills it whole by direct acceptance, pledging any two or
 *         all three of those assets.
 * @dev    The fill takes the signed offer's own checks
 *         ({LibSignedOffer.vetFailure}: deadline, expiry, the signer's
 *         cancelled nonce and cancel floor, the fee caps, the allowed taker,
 *         the co-signature, an order already filled or cancelled), keyed by
 *         the basket order's own hash, so a single signed offer never fills
 *         as a basket nor the reverse. The order is marked filled before any
 *         value moves, materialized from the lender's vault
 *         ({BasketOfferFacet.createSignedBasketOfferVault}), then filled by
 *         the one basket fill ({LibBasketFill.fill}) under the order hash.
 *
 *         Only a lender's order, vault-backed, signed alone (no offer set)
 *         and without the Full tariff opt-in is admitted here; anything else
 *         is refused by name.
 *
 *         **Refreshed together with BasketOfferFacet, OfferAcceptFacet,
 *         OfferAcceptTermsFacet, BasketLoanFacet, LoanFacet and
 *         LoanOpenRecordFacet.**
 */
contract BasketSignedOfferFacet is DiamondReentrancyGuard, DiamondPausable, IVaipakamErrors {
    /**
     * @notice Fill a lender's signed basket order whole, as the borrower.
     * @param o         The order's terms: a lender's signed offer, every
     *                  single collateral field zero.
     * @param legs      The assets the lender named, each `(asset, 0, cap)`.
     * @param sig       The lender's EIP-712 signature over the basket order
     *                  (EOA or ERC-1271).
     * @param basket    The caller's signed basket acceptance: any two or all
     *                  three of the named assets with the amount pledged from
     *                  the caller's wallet, cap 0; the acceptance names the
     *                  order hash as its offer key.
     * @param acceptSig ECDSA / ERC-1271 signature over `basket`, by the caller.
     * @param auth      The order's co-signer's authorization of this fill;
     *                  ignored when the order names no co-signer.
     * @return loanId   The loan opened.
     */
    function acceptSignedBasketOffer(
        LibSignedOffer.SignedOffer calldata o,
        LibBasketAcceptTerms.CollateralLeg[] calldata legs,
        bytes calldata sig,
        LibBasketAcceptTerms.BasketAcceptTerms calldata basket,
        bytes calldata acceptSig,
        LibSignedOffer.FillAuth calldata auth
    ) external nonReentrant whenNotPaused returns (uint256 loanId) {
        bytes32 orderHash = _vetOrder(o, legs, sig, auth);
        // Marked filled before any value moves (CEI).
        uint256 amount = LibSignedOffer.bookDirectFill(o, orderHash);
        uint256 offerId = _materialize(o, legs);
        loanId = LibBasketFill.fill(offerId, orderHash, basket, acceptSig, msg.sender);
        emit SignedOfferFacet.SignedOfferFilled(orderHash, o.signer, msg.sender, offerId, loanId, amount);
    }

    /**
     * @notice Cancel a signed basket order on-chain: ends its order
     *         hash, so no fill can bind it. Signer only. Open while the
     *         platform is paused, like every other signed-offer cancel.
     * @param o    The order's terms.
     * @param legs The order's named assets.
     */
    function cancelSignedBasketOffer(
        LibSignedOffer.SignedOffer calldata o,
        LibBasketAcceptTerms.CollateralLeg[] calldata legs
    ) external {
        if (msg.sender != o.signer) revert SignedOfferFacet.NotSignedOfferSigner();
        bytes32 orderHash = LibBasketSignedOffer.hashStruct(o, legs);
        LibSignedOffer.end(orderHash);
        emit SignedOfferFacet.SignedOfferCancelled(orderHash, o.signer);
    }

    /// @dev The order's shape, the signed offer's fill checks for the whole
    ///      order taken by the caller, then the lender's signature. Returns
    ///      the order hash.
    function _vetOrder(
        LibSignedOffer.SignedOffer calldata o,
        LibBasketAcceptTerms.CollateralLeg[] calldata legs,
        bytes calldata sig,
        LibSignedOffer.FillAuth calldata auth
    ) private view returns (bytes32 orderHash) {
        if (o.offerType != uint8(LibVaipakam.OfferType.Lender) || o.creatorFull) {
            revert OfferMaterializeFacet.SignedOfferUnsupportedShape();
        }
        orderHash = LibBasketSignedOffer.hashStruct(o, legs);
        LibSignedOffer.revertFor(o, orderHash, msg.sender, LibSignedOffer.vetFailure(o, orderHash, msg.sender, auth));
        if (!LibBasketSignedOffer.verify(o.signer, orderHash, sig)) revert LibSignedOffer.SignedOfferBadSignature();
    }

    /// @dev Materialize the order from the lender's vault through the basket
    ///      offer host (a low-level self-call: the typed call's encode of the
    ///      offer parameters is deep).
    function _materialize(LibSignedOffer.SignedOffer calldata o, LibBasketAcceptTerms.CollateralLeg[] calldata legs)
        private
        returns (uint256 offerId)
    {
        bytes memory res = LibFacet.crossFacetCallReturn(
            abi.encodeCall(
                BasketOfferFacet.createSignedBasketOfferVault,
                (
                    o.signer,
                    LibSignedOffer.toCreateOfferParams(o),
                    LibBasketAcceptTerms.toLegs(legs),
                    LibSignedOffer.limitsOf(o)
                )
            ),
            SignedOfferFacet.SignedOfferCallFailed.selector
        );
        offerId = abi.decode(res, (uint256));
    }
}
