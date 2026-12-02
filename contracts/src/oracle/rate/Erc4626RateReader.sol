// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IRateReader} from "../../interfaces/IRateReader.sol";
import {LibSafeRead} from "../LibSafeRead.sol";

/**
 * @title  Erc4626RateReader
 * @author Vaipakam Developer Team
 * @notice The token-rate reader for a vault share that follows ERC-4626
 *         (#3683): the rate is what one whole share converts to through the
 *         vault's own `convertToAssets`. No settings, no owner.
 * @dev    The price guard never takes this rate as it stands: it caps a rise
 *         at the binding's daily bound and distrusts a large fall, so a share
 *         price pushed up in one transaction (a donation to the vault) moves
 *         the collateral value by one day's bound at most.
 */
contract Erc4626RateReader is IRateReader {
    error NotTheUnderlying(address token, address underlying, address asset);

    /// @notice One of the vault's reads failed or answered in another shape.
    ///         The guard reads the revert as no rate.
    error VaultReadFailed(address token);

    /// @notice The gas each of the four reads is handed. All four fit the
    ///         guard's bound for one rate read.
    uint256 public constant VAULT_READ_GAS = 30_000;

    /// @inheritdoc IRateReader
    /// @dev Every read is the price guard's safe read ({LibSafeRead}), so a
    ///      vault answering in another shape fails here by name rather than
    ///      in a decoder.
    function rate(address token, address underlying) external view returns (uint256 rate1e18) {
        (bool ok, address asset) = LibSafeRead.addressWord(token, abi.encodeCall(IERC4626.asset, ()), VAULT_READ_GAS);
        if (!ok) revert VaultReadFailed(token);
        if (asset != underlying) revert NotTheUnderlying(token, underlying, asset);
        uint256 shareDec;
        uint256 assetDec;
        (ok, shareDec) = LibSafeRead.uintWord(token, abi.encodeCall(IERC20Metadata.decimals, ()), VAULT_READ_GAS, 8);
        if (!ok || shareDec > 36) revert VaultReadFailed(token);
        (ok, assetDec) = LibSafeRead.uintWord(asset, abi.encodeCall(IERC20Metadata.decimals, ()), VAULT_READ_GAS, 8);
        if (!ok || assetDec > 36) revert VaultReadFailed(token);
        uint256 assets;
        (ok, assets) =
            LibSafeRead.uintWord(token, abi.encodeCall(IERC4626.convertToAssets, (10 ** shareDec)), VAULT_READ_GAS, 256);
        if (!ok) revert VaultReadFailed(token);
        rate1e18 = Math.mulDiv(assets, 1e18, 10 ** assetDec);
    }
}
