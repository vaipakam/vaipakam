// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title  LibBasketStage
 * @notice #4537 — the acceptor's side of a basket, handed from the basket
 *         entry that fills an offer to the basket host that opens the loan,
 *         within one transaction.
 * @dev    The accept reads the acceptor's legs (a borrower's assets and
 *         amounts against a lender's offer, or a lender's caps against a
 *         borrower's offer) and the loan is opened two self-calls deeper
 *         ({LoanFacet.initiateLoan}, then {BasketLoanFacet.openBasketCollateral}).
 *         The legs travel in transient storage, keyed by the offer they fill,
 *         instead of widening the fill value every route carries. The host
 *         takes them once and clears them, so nothing survives the step and a
 *         second fill in the same transaction stages its own.
 *
 *         Layout from {SLOT}: the offer id, the leg count, then three words
 *         per leg (asset, amount, and the cap in basis points in the low 16
 *         bits with the borrower's line bound, #4475, in the next 16).
 */
library LibBasketStage {
    /// @notice No legs are staged for the offer being filled, or legs staged
    ///         for another offer are still waiting.
    error BasketStageMismatch(uint256 offerId);

    /// @dev keccak256("vaipakam.basket.stage") - 1.
    uint256 private constant SLOT = uint256(keccak256("vaipakam.basket.stage")) - 1;

    /// @notice Stage `legs` as the acceptor's side of a fill of `offerId`.
    ///         Each leg's `lenderCapBps` carries the acceptor's cap (a lender
    ///         accepting a borrower's offer), zero otherwise; `minLineBps`
    ///         carries the acceptor's line bound per leg (a borrower accepting
    ///         a lender's offer); `openingCapBps` is ignored. Refuses while another stage is waiting.
    function stage(uint256 offerId, LibVaipakam.BasketLeg[] memory legs) internal {
        uint256 base = SLOT;
        uint256 n = legs.length;
        if (n > LibVaipakam.BASKET_MAX_LEGS) revert LibLoanCollateral.BasketLegsInvalid();
        uint256 waiting;
        assembly ("memory-safe") {
            waiting := tload(base)
        }
        if (waiting != 0 || offerId == 0) revert BasketStageMismatch(offerId);
        assembly ("memory-safe") {
            tstore(base, offerId)
            tstore(add(base, 1), n)
        }
        for (uint256 i; i < n; ++i) {
            address a = legs[i].asset;
            uint256 amt = legs[i].amount;
            uint256 cap = uint256(legs[i].lenderCapBps) | (uint256(legs[i].minLineBps) << 16);
            assembly ("memory-safe") {
                let at := add(base, add(2, mul(i, 3)))
                tstore(at, a)
                tstore(add(at, 1), amt)
                tstore(add(at, 2), cap)
            }
        }
    }

    /// @notice Whether legs are staged for `offerId` (never for id 0).
    function isStaged(uint256 offerId) internal view returns (bool) {
        uint256 base = SLOT;
        uint256 staged;
        assembly ("memory-safe") {
            staged := tload(base)
        }
        return offerId != 0 && staged == offerId;
    }

    /// @notice The legs staged for `offerId`, left staged: the accept reads
    ///         the borrower's legs to move them into its vault before the
    ///         loan opens. Refuses when none are staged for it.
    function peek(uint256 offerId) internal view returns (LibVaipakam.BasketLeg[] memory legs) {
        if (!isStaged(offerId)) revert BasketStageMismatch(offerId);
        uint256 base = SLOT;
        uint256 n;
        assembly ("memory-safe") {
            n := tload(add(base, 1))
        }
        legs = new LibVaipakam.BasketLeg[](n);
        for (uint256 i; i < n; ++i) {
            address a;
            uint256 amt;
            uint256 cap;
            assembly ("memory-safe") {
                let at := add(base, add(2, mul(i, 3)))
                a := tload(at)
                amt := tload(add(at, 1))
                cap := tload(add(at, 2))
            }
            legs[i] = LibVaipakam.BasketLeg(a, amt, 0, uint16(cap), uint16(cap >> 16));
        }
    }

    /// @notice Take the legs staged for `offerId` and clear the stage.
    ///         Refuses when none are staged for it.
    function take(uint256 offerId) internal returns (LibVaipakam.BasketLeg[] memory legs) {
        legs = peek(offerId);
        uint256 base = SLOT;
        uint256 n = legs.length;
        for (uint256 i; i < n; ++i) {
            assembly ("memory-safe") {
                let at := add(base, add(2, mul(i, 3)))
                tstore(at, 0)
                tstore(add(at, 1), 0)
                tstore(add(at, 2), 0)
            }
        }
        assembly ("memory-safe") {
            tstore(base, 0)
            tstore(add(base, 1), 0)
        }
    }
}
