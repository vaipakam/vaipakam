// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {LibVaipakam} from "./LibVaipakam.sol";

/**
 * @title  LibAssetKind
 * @author Vaipakam Developer Team
 * @notice The one rule for the kind an asset is taken as (PLT-110): an asset
 *         that answers as an ERC-721 or an ERC-1155 is never taken in, or
 *         opened on, as an ERC-20, and an asset stated to be an NFT must
 *         answer as that standard. An ERC-20 `transferFrom` and an ERC-721
 *         one share a selector, and token #1 moved that way changes a balance
 *         by exactly one, so no measured arrival can tell them apart.
 * @dev    Asked where an asset is ADMITTED: a wallet's own deposit into its
 *         vault, the vault's own Permit2 pull, an adoption, a lending balance,
 *         an offer, a basket's legs, and every new loan (`LoanFacet`, which
 *         every opening route reaches). The openings need it as well as the
 *         arrivals: a vault's record keys an ERC-20 as token id 0, the same
 *         key as token #0 of a collection it holds, so a step that draws what
 *         is already in the vault pulls nothing.
 *
 *         Never asked on a loan that is open or a payment out of a vault (a
 *         repayment, a collateral top-up, a default, a liquidation, a claim, a
 *         withdrawal): those move an asset admitted at the opening, and one
 *         that later changes its answer must not be able to block them.
 */
library LibAssetKind {
    /// @dev What ERC-165 lets an answer cost.
    uint256 private constant ANSWER_GAS = 30_000;

    /// @notice `asset` does not answer as `kind` (an `AssetType`): stated as
    ///         an ERC-20 but answers as an NFT, or stated as an NFT of one
    ///         standard but does not answer as it.
    error AssetNotOfStatedKind(address asset, uint8 kind);

    /// @dev `IERC165.supportsInterface`'s selector, as the number the call
    ///      below writes (an asset that answers proves it in the tests).
    uint256 private constant ASK = 0x01ffc9a7;

    /// @notice Refuse `asset` unless it may be taken as `kind`.
    function requireKind(address asset, LibVaipakam.AssetType kind) internal view {
        if (kind == LibVaipakam.AssetType.ERC20) return requireFungible(asset);
        // An answer of zero and no answer are both a refusal.
        if (_ask(asset, kind == LibVaipakam.AssetType.ERC721 ? type(IERC721).interfaceId : type(IERC1155).interfaceId) < 2) {
            revert AssetNotOfStatedKind(asset, uint8(kind));
        }
    }

    /// @notice Refuse `asset` if it answers as an ERC-721 or an ERC-1155. One
    ///         that does not answer passes: most ERC-20s carry no ERC-165.
    /// @dev    An asset that leaves the first question unanswered is not asked
    ///         the second: a token whose fallback writes (a wrapped native
    ///         coin's) spends the whole gas cap on each.
    function requireFungible(address asset) internal view {
        uint256 answer = _ask(asset, type(IERC721).interfaceId);
        if (answer == 1) answer = _ask(asset, type(IERC1155).interfaceId);
        if (answer > 1) revert AssetNotOfStatedKind(asset, uint8(LibVaipakam.AssetType.ERC20));
    }

    /// @notice Every asset an offer or a new loan counts in amounts is one:
    ///         both sides of a token loan, except collateral stated as an NFT,
    ///         or a rental's prepayment. An NFT side is asked its own kind
    ///         where it is deposited.
    function requireAmounts(
        LibVaipakam.AssetType lentKind,
        address lent,
        LibVaipakam.AssetType collateralKind,
        address collateral,
        address prepay
    ) internal view {
        if (lentKind != LibVaipakam.AssetType.ERC20) return requireFungible(prepay);
        requireFungible(lent);
        if (collateralKind == LibVaipakam.AssetType.ERC20) requireFungible(collateral);
    }

    /// @dev Ask `asset` whether it supports `id`: 0 no answer, 1 no, 2 yes
    ///      (any non-zero word). A failed call, one that runs out of the gas
    ///      ERC-165 allows and an answer shorter than a word are no answer. In
    ///      assembly because it is compiled into facets near the EIP-170
    ///      ceiling, and because it reads one word of the answer whatever
    ///      length the asset returns.
    function _ask(address asset, bytes4 id) private view returns (uint256 answer) {
        // Touches scratch space only (0x00 to 0x3f), so it is memory-safe.
        assembly ("memory-safe") {
            mstore(0x00, ASK)
            mstore(0x20, id)
            if staticcall(ANSWER_GAS, asset, 0x1c, 0x24, 0x00, 0x20) {
                if gt(returndatasize(), 0x1f) { answer := add(1, iszero(iszero(mload(0x00)))) }
            }
        }
    }
}
