// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLienTypes as LT} from "../../src/vault/LibVaultLienTypes.sol";
import {VaultLedger} from "../../src/vault/VaultLedger.sol";
import {VaipakamVaultImplementation} from "../../src/VaipakamVaultImplementation.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";

/// @notice #4537 part B — reads a basket's lien from the owner's vault, the
///         record the vault itself keeps: each leg's asset, amount and limit.
library LibTestBasketLien {
    function legs(address diamond, address who, uint8 class_, uint256 ref) internal returns (LT.Leg[] memory) {
        address vault = VaultFactoryFacet(diamond).getUserVaultAddress(who);
        if (vault == address(0)) return new LT.Leg[](0);
        return abi.decode(
            VaipakamVaultImplementation(payable(vault)).ledger(abi.encodeCall(VaultLedger.basketLegsOf, (class_, ref))),
            (LT.Leg[])
        );
    }

    function loanLegs(address diamond, address who, uint256 loanId) internal returns (LT.Leg[] memory) {
        return legs(diamond, who, LT.COLLATERAL, loanId);
    }

    function offerLegs(address diamond, address who, uint256 offerId) internal returns (LT.Leg[] memory) {
        return legs(diamond, who, LT.OFFER_PRINCIPAL, offerId);
    }

    /// @notice The lien row itself (its commitment and signed terms).
    function row(address diamond, address who, uint8 class_, uint256 ref) internal returns (LT.Lien memory r) {
        address vault = VaultFactoryFacet(diamond).getUserVaultAddress(who);
        if (vault == address(0)) return r;
        return abi.decode(
            VaipakamVaultImplementation(payable(vault)).ledger(abi.encodeCall(VaultLedger.lienOf, (class_, ref))),
            (LT.Lien)
        );
    }
}
