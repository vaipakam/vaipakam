// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SignatureChecker} from
    "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {LibSignedOffer} from "./LibSignedOffer.sol";
import {LibBasketAcceptTerms} from "./LibBasketAcceptTerms.sol";

/**
 * @title  LibBasketSignedOffer
 * @author Vaipakam Developer Team
 * @notice The EIP-712 order a lender signs to offer a basket loan off the
 *         book (#4537 A3c): every term of a signed offer
 *         ({LibSignedOffer.SignedOffer}, its single collateral fields zero)
 *         and the assets it accepts as a typed array the wallet shows one by
 *         one, each with the lender's cap.
 * @dev    A separate type, never a hash of the legs folded into the signed
 *         offer, so a single signed offer can never be filled as a basket or
 *         the reverse. It shares the signed offer's domain
 *         ({LibSignedOffer.domainSeparator}) and its cancel rules (nonce,
 *         cancel floor, the filled ledger keyed by this order's hash).
 *
 *         Each leg is `CollateralLeg(asset, 0, capBps, 0)`: the asset the
 *         lender names and its cap in basis points (1 to 10000); the amount
 *         and the line bound (#4475) are the borrower's, chosen at the fill.
 *         The order's single bound fields are zero, as on every basket.
 */
library LibBasketSignedOffer {
    /// @dev keccak256 of the order's type: the primary type, then the
    ///      referenced types in alphabetical order (EIP-712 encodeType),
    ///      {LibBasketAcceptTerms.COLLATERAL_LEG_TYPE} and the signed offer's
    ///      body. Written as ONE literal so the compiler folds the hash (a
    ///      composed string is hashed at run time and carries the whole
    ///      string in the bytecode). `SignedOfferTypeStringsTest` pins it to
    ///      the composed string.
    bytes32 internal constant SIGNED_BASKET_OFFER_TYPEHASH = keccak256(
        "SignedBasketOffer(SignedOffer offer,CollateralLeg[] legs)"
        "CollateralLeg(address asset,uint256 amount,uint16 capBps,uint16 minLineBps)"
        "SignedOffer("
        "uint8 offerType,"
        "address lendingAsset,"
        "uint256 amount,"
        "uint256 amountMax,"
        "uint256 interestRateBps,"
        "uint256 interestRateBpsMax,"
        "address collateralAsset,"
        "uint256 collateralAmount,"
        "uint256 collateralAmountMax,"
        "uint256 durationDays,"
        "uint8 assetType,"
        "uint8 collateralAssetType,"
        "uint256 tokenId,"
        "uint256 quantity,"
        "uint256 collateralTokenId,"
        "uint256 collateralQuantity,"
        "address prepayAsset,"
        "bool allowsPartialRepay,"
        "bool allowsPrepayListing,"
        "bool allowsParallelSale,"
        "uint64 expiresAt,"
        "uint8 fillMode,"
        "uint8 periodicInterestCadence,"
        "uint256 refinanceTargetLoanId,"
        "bool useFullTermInterest,"
        "uint8 lifecycleFlex,"
        "address integrator,"
        "bool creatorFull,"
        "uint256 creatorMaxCStar,"
        "bool creatorAllowFullDowngrade,"
        "uint16 maxTreasuryFeeBps,"
        "uint16 maxLoanInitiationFeeBps,"
        "address allowedTaker,"
        "address coSigner,"
        "address signer,"
        "uint256 nonce,"
        "uint256 deadline,"
        "uint8 setKind,"
        "uint256 setLow,"
        "uint256 setHigh,"
        "bytes32 setRoot,"
        "uint32 setListCount,"
        "bytes32 setListHash,"
        "bytes32 exclusionsHash,"
        "uint16 loans,"
        "uint64 startTime,"
        "uint8 linkKind,"
        "int16 linkMarginBps,"
        "bool rateFarFromAverageAcknowledged,"
        "uint16 minLiquidationLtvBps,"
        "uint16 maxLiqDiscountBps,"
        "uint64 dueBy,"
        "bytes32 takerRoot,"
        "uint64 listOpenAt,"
        "uint64 openToAllAt,"
        "uint16 maxPriceMoveBps,"
        "uint256 refCollateralPrice1e18,"
        "uint256 refPrincipalPrice1e18,"
        "uint64 settingsVersion,"
        "bool lendingAssetIlliquid,"
        "bool collateralAssetIlliquid"
        ")"
    );

    /// @notice The EIP-712 struct hash of the order (its order hash).
    function hashStruct(LibSignedOffer.SignedOffer memory o, LibBasketAcceptTerms.CollateralLeg[] memory legs)
        internal
        pure
        returns (bytes32)
    {
        uint256 n = legs.length;
        bytes32[] memory legHashes = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            legHashes[i] = keccak256(
                abi.encode(
                    LibBasketAcceptTerms.COLLATERAL_LEG_TYPEHASH,
                    legs[i].asset,
                    legs[i].amount,
                    legs[i].capBps,
                    legs[i].minLineBps
                )
            );
        }
        return keccak256(
            abi.encode(SIGNED_BASKET_OFFER_TYPEHASH, LibSignedOffer.hashStruct(o), keccak256(abi.encodePacked(legHashes)))
        );
    }

    /// @notice Whether `o.signer` signed the order with hash `orderHash` in
    ///         the signed-offer domain (an EOA signature or an ERC-1271 one).
    function verify(address signer, bytes32 orderHash, bytes memory signature) internal view returns (bool) {
        return SignatureChecker.isValidSignatureNow(
            signer, keccak256(abi.encodePacked("\x19\x01", LibSignedOffer.domainSeparator(), orderHash)), signature
        );
    }
}
