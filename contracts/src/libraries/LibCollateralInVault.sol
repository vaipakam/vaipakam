// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibListingEscrow} from "./LibListingEscrow.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";

/**
 * @title  LibCollateralInVault
 * @author Vaipakam Developer Team
 * @notice Whether a vault really holds a loan's whole collateral, by the
 *         token's own answer. A failed move counts as the token refusing it
 *         only when it does. A multi-unit lot still in the vault's own locker
 *         of this loan's listing counts as held.
 */
library LibCollateralInVault {
    /// @notice Whether `vault` holds all of the single collateral asset of
    ///         `loan`.
    function whole(address vault, LibVaipakam.Loan storage loan) internal view returns (bool) {
        if (vault == address(0)) return false;
        address asset = LibLoanCollateral.asset(loan);
        LibVaipakam.AssetType t = LibLoanCollateral.assetType(loan);
        if (t == LibVaipakam.AssetType.ERC20) {
            return IERC20(asset).balanceOf(vault) >= LibLoanCollateral.amount(loan);
        }
        if (t == LibVaipakam.AssetType.ERC721) {
            try IERC721(asset).ownerOf(LibLoanCollateral.tokenId(loan)) returns (address o) {
                return o == vault;
            } catch {
                return false;
            }
        }
        uint256 id = LibLoanCollateral.tokenId(loan);
        return IERC1155(asset).balanceOf(vault, id) + LibListingEscrow.heldFor(vault, false, loan.id, asset, id)
            >= LibLoanCollateral.quantity(loan);
    }
}
