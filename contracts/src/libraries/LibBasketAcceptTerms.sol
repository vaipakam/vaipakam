// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultCommitmentTypes as T} from "../vault/LibVaultCommitmentTypes.sol";
import {LibAcceptTerms} from "./LibAcceptTerms.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";

/**
 * @title  LibBasketAcceptTerms
 * @author Vaipakam Developer Team
 * @notice The acceptance of a basket offer (#4537): every term a single
 *         acceptance binds ({LibAcceptTerms.AcceptTerms}), plus the basket's
 *         legs, each a field the wallet shows by name.
 * @dev    The acceptor signs it as a commitment its own vault checks
 *         (`LibVaultCommitmentTypes.KIND_BASKET_ACCEPT`, in the vault's
 *         domain), a kind of its own, so a single acceptance can never be
 *         replayed as a basket one or the reverse. It shares the single
 *         acceptance's nonce space ({LibAcceptTerms.consumeNonce}). A
 *         borrower acceptor's vault holds the legs it signs for the loan's
 *         basket collateral lien, which opens under the commitment only as
 *         exactly those legs.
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

    /// @notice The acceptor's commitment terms for `b` (#4537 part B): a
    ///         `LibVaultCommitmentTypes.KIND_BASKET_ACCEPT`, which the
    ///         acceptor's VAULT checks in its own EIP-712 domain ("Vaipakam
    ///         Vault"), as it does a single acceptance. The single
    ///         acceptance's commitment terms ({LibAcceptTerms.commitmentTerms};
    ///         every single-collateral field zero, so its header names
    ///         nothing), then the legs in three fixed slots of asset, amount,
    ///         cap and lowest line, an unused slot all zero.
    function commitmentTerms(BasketAcceptTerms memory b) internal pure returns (bytes memory) {
        uint256 n = b.legs.length;
        if (n > T.BASKET_LEG_SLOTS) revert LibLoanCollateral.BasketLegsInvalid();
        CollateralLeg[3] memory slots;
        for (uint256 i; i < n; ++i) {
            slots[i] = b.legs[i];
        }
        return bytes.concat(
            LibAcceptTerms.commitmentTerms(b.terms),
            abi.encode(slots[0].asset, slots[0].amount, slots[0].capBps, slots[0].minLineBps),
            abi.encode(slots[1].asset, slots[1].amount, slots[1].capBps, slots[1].minLineBps),
            abi.encode(slots[2].asset, slots[2].amount, slots[2].capBps, slots[2].minLineBps)
        );
    }

    /// @notice Refuse legs that are no basket: the one basket shape
    ///         ({LibLoanCollateral.requireBasketShape}), and an amount on every
    ///         leg. Asked before the acceptor's vault is.
    function requireShape(CollateralLeg[] memory legs, address lendingAsset) internal pure {
        LibVaipakam.BasketLeg[] memory shape = new LibVaipakam.BasketLeg[](legs.length);
        for (uint256 i; i < legs.length; ++i) {
            if (legs[i].amount == 0) revert LibLoanCollateral.BasketLegsInvalid();
            shape[i].asset = legs[i].asset;
        }
        LibLoanCollateral.requireBasketShape(shape, lendingAsset);
    }

    /// @notice The struct hash of the acceptor's commitment for `b`.
    function commitmentHash(BasketAcceptTerms memory b) internal pure returns (bytes32) {
        return T.structHash(T.KIND_BASKET_ACCEPT, commitmentTerms(b));
    }

    /// @notice The EIP-712 digest the acceptor signs for `b`, in the domain
    ///         of its vault `vault`. For signers and tests: no facet calls it
    ///         (the vault checks the signature itself).
    function digestFor(BasketAcceptTerms memory b, address vault) internal view returns (bytes32) {
        bytes32 ds = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam Vault"),
                keccak256("1"),
                block.chainid,
                vault
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", ds, commitmentHash(b)));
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
