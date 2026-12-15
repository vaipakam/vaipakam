// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SignatureChecker} from
    "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LibAcceptTerms} from "./LibAcceptTerms.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibBasketAcceptTerms
 * @author Vaipakam Developer Team
 * @notice The EIP-712 acceptance of a basket offer (#4537): every term a
 *         single acceptance binds ({LibAcceptTerms.AcceptTerms}), plus the
 *         basket's legs as a typed array the wallet shows one by one.
 * @dev    A separate type, never a hash of the legs folded into the single
 *         acceptance, so the wallet renders each leg (asset, amount, cap)
 *         and a single acceptance can never be replayed as a basket one or
 *         the reverse. It shares the single acceptance's domain
 *         ({LibAcceptTerms.domainSeparator}) and its nonce space
 *         ({LibAcceptTerms.consumeNonce}).
 *
 *         The legs are the acceptor's side of the basket:
 *         - accepting a borrower's offer (the acceptor lends): the offer's
 *           assets and amounts in its order, restated, with the lender's cap
 *           per leg in basis points (0 = the tier's cap alone, at most 100%);
 *         - accepting a lender's offer (the acceptor borrows): any two or all
 *           three of the lender's named assets, each with the amount the
 *           borrower pledges, and cap 0 (the lender's caps are on its offer).
 *         The loan's opening host checks the legs against the offer's record
 *         ({BasketLoanFacet}); the terms bind every other field against the
 *         stored offer, with every single-collateral field zero.
 */
library LibBasketAcceptTerms {
    /// @notice One leg of the basket, as the acceptor signs it.
    struct CollateralLeg {
        address asset;
        uint256 amount;
        uint16 capBps;
        /// @dev #4475 — the lowest liquidation line the borrower accepts for
        ///      this leg (0 = any). A borrower accepting a lender's offer
        ///      states it; a lender accepting a borrower's offer leaves it 0
        ///      (the borrower's offer carries its own).
        uint16 minLineBps;
    }

    /// @notice A basket acceptance: the single acceptance's terms and the legs.
    struct BasketAcceptTerms {
        LibAcceptTerms.AcceptTerms terms;
        CollateralLeg[] legs;
    }

    /// @dev The leg type string.
    string internal constant COLLATERAL_LEG_TYPE = "CollateralLeg(address asset,uint256 amount,uint16 capBps,uint16 minLineBps)";

    /// @dev keccak256 of {COLLATERAL_LEG_TYPE}.
    bytes32 internal constant COLLATERAL_LEG_TYPEHASH = keccak256(bytes(COLLATERAL_LEG_TYPE));

    /// @dev keccak256 of the basket acceptance's type: the primary type, then
    ///      the referenced types in alphabetical order (EIP-712 encodeType).
    bytes32 internal constant BASKET_ACCEPT_TERMS_TYPEHASH = keccak256(
        abi.encodePacked(
            "BasketAcceptTerms(AcceptTerms terms,CollateralLeg[] legs)",
            LibAcceptTerms.ACCEPT_TERMS_TYPE,
            COLLATERAL_LEG_TYPE
        )
    );

    /// @notice The EIP-712 struct hash of `b`.
    function hashStruct(BasketAcceptTerms memory b) internal pure returns (bytes32) {
        uint256 n = b.legs.length;
        bytes32[] memory legHashes = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            CollateralLeg memory l = b.legs[i];
            legHashes[i] = keccak256(abi.encode(COLLATERAL_LEG_TYPEHASH, l.asset, l.amount, l.capBps, l.minLineBps));
        }
        return keccak256(
            abi.encode(
                BASKET_ACCEPT_TERMS_TYPEHASH,
                LibAcceptTerms.hashStruct(b.terms),
                keccak256(abi.encodePacked(legHashes))
            )
        );
    }

    /// @notice The digest the acceptor signs, in the acceptance domain.
    function digest(BasketAcceptTerms memory b) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", LibAcceptTerms.domainSeparator(), hashStruct(b)));
    }

    /// @notice As {digest}, for an explicit Diamond address (tests, tooling);
    ///         not called by any facet.
    function digestFor(BasketAcceptTerms memory b, address verifyingContract) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked("\x19\x01", LibAcceptTerms.domainSeparatorFor(verifyingContract), hashStruct(b))
        );
    }

    /// @notice Whether `b.terms.acceptor` signed `b` (an EOA signature or an
    ///         ERC-1271 one).
    function verify(BasketAcceptTerms memory b, bytes memory signature) internal view returns (bool) {
        return SignatureChecker.isValidSignatureNow(b.terms.acceptor, digest(b), signature);
    }

    /// @notice The legs as the opening host reads them: each leg's cap in
    ///         `lenderCapBps`, the line bound in `minLineBps`, no opening cap
    ///         yet.
    function toLegs(CollateralLeg[] memory legs) internal pure returns (LibVaipakam.BasketLeg[] memory out) {
        uint256 n = legs.length;
        out = new LibVaipakam.BasketLeg[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = LibVaipakam.BasketLeg(legs[i].asset, legs[i].amount, 0, legs[i].capBps, legs[i].minLineBps);
        }
    }
}
