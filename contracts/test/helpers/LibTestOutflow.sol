// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultOutflowFacet} from "../../src/facets/VaultOutflowFacet.sol";
import {VaultOutflowTypes, OutflowReason} from "../../src/vault/VaultOutflowTypes.sol";
import {LibTestGuard} from "./LibTestGuard.sol";
import {LibTestWalletPass, WalletPassRunner} from "./LibTestWalletPass.sol";

/// @title  LibTestOutflow
/// @notice #3205 part 2 — the test-side replacement for the retired
///         `VaultFactoryFacet.vaultWithdraw*` calls a fixture made AS the
///         Diamond. Every vault outflow now names a class; a fixture that only
///         needs "move this out of that vault" gets the class the old call's
///         recipient implies: the Diamond itself (Diamond transient), the
///         vault's own owner (Owner), or anyone else (Incentive, the class
///         whose recipient the caller names). The caller must be pranked as
///         the Diamond, as before; the call runs with the Diamond's guard
///         marked held, as every real vault move does (#3432).
library LibTestOutflow {
    /// @notice The `ref` a fixture's move carries: no loan has this id.
    uint256 internal constant NO_LOAN = type(uint256).max;

    function withdrawERC20(address diamond, address user, address token, address recipient, uint256 amount)
        internal
        returns (uint256)
    {
        return _go(diamond, user, VaultOutflowTypes.AssetKind.ERC20, token, 0, amount, recipient);
    }

    function withdrawERC721(address diamond, address user, address nft, uint256 tokenId, address recipient) internal {
        _go(diamond, user, VaultOutflowTypes.AssetKind.ERC721, nft, tokenId, 1, recipient);
    }

    function withdrawERC1155(address diamond, address user, address nft, uint256 tokenId, uint256 amount, address recipient)
        internal
    {
        _go(diamond, user, VaultOutflowTypes.AssetKind.ERC1155, nft, tokenId, amount, recipient);
    }

    function _go(
        address diamond,
        address user,
        VaultOutflowTypes.AssetKind kind,
        address asset,
        uint256 tokenId,
        uint256 amount,
        address recipient
    ) private returns (uint256) {
        VaultOutflowTypes.OutflowClass c = recipient == diamond
            ? VaultOutflowTypes.OutflowClass.DiamondTransient
            : (recipient == user ? VaultOutflowTypes.OutflowClass.Owner : VaultOutflowTypes.OutflowClass.Incentive);
        LibTestGuard.hold(diamond);
        VaultOutflowTypes.Outflow memory o = VaultOutflowTypes.Outflow({
                kind: kind,
                asset: asset,
                tokenId: tokenId,
                amount: amount,
                to: recipient,
                class_: c,
                // #4211 — a move into the Diamond must name what it is for
                // (ref 0 is refused there). A fixture's move stands for no
                // real loan, so it names an id no loan carries.
                ref: NO_LOAN,
                positionToken: 0,
                reason: OutflowReason.WITHDRAW,
                counterRef: 0
            });
        uint256 delivered;
        if (c == VaultOutflowTypes.OutflowClass.Owner) {
            // The owner's wallet is paid only under the withdrawal limit's
            // one-use permission; the fixture stands in for the limit too.
            bytes memory ret = LibTestWalletPass.run(
                diamond,
                WalletPassRunner.Pass(false, user, uint8(kind), asset, tokenId, amount),
                abi.encodeCall(VaultOutflowFacet.vaultOutflow, (user, o))
            );
            // Empty only after a revert the test expected.
            if (ret.length != 0) delivered = abi.decode(ret, (uint256));
        } else {
            delivered = VaultOutflowFacet(diamond).vaultOutflow(user, o);
        }
        LibTestGuard.release(diamond);
        return delivered;
    }
}
