// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @title LibRetiredSelectors
/// @notice The selectors of the identity-tier and country-pair surface this
///         build does not carry. The functions are not in the source, so each
///         selector is computed from its signature.
/// @dev Read by the launch check, which refuses a Diamond that routes any of
///      these.
library LibRetiredSelectors {
    /// @notice Every retired identity / country-pair selector.
    function identitySurface() internal pure returns (bytes4[] memory s) {
        s = new bytes4[](19);
        s[0] = bytes4(keccak256("setUserCountry(string)"));
        s[1] = bytes4(keccak256("getUserCountry(address)"));
        s[2] = bytes4(keccak256("updateKYCStatus(address,bool)"));
        s[3] = bytes4(keccak256("isKYCVerified(address)"));
        s[4] = bytes4(keccak256("setTradeAllowance(string,string,bool)"));
        s[5] = bytes4(keccak256("updateKYCTier(address,uint8)"));
        s[6] = bytes4(keccak256("getKYCTier(address)"));
        s[7] = bytes4(keccak256("meetsKYCRequirement(address,uint256)"));
        s[8] = bytes4(keccak256("updateKYCThresholds(uint256,uint256)"));
        s[9] = bytes4(keccak256("getKYCThresholds()"));
        s[10] = bytes4(keccak256("setKYCEnforcement(bool)"));
        s[11] = bytes4(keccak256("isKYCEnforcementEnabled()"));
        s[12] = bytes4(keccak256("KYC_ADMIN_ROLE()"));
        s[13] = bytes4(keccak256("defaultKycAdmission(uint256)"));
        s[14] = bytes4(keccak256("getCompatibleOffers(address,uint256,uint256)"));
        s[15] = bytes4(keccak256("calculateTransactionValueNumeraire(uint256,uint256)"));
        s[16] = bytes4(keccak256("basketTransactionValue(uint256,uint256)"));
        s[17] = bytes4(keccak256("getLiquidNumeraireValue(address,uint256)"));
        s[18] = bytes4(keccak256("getLiquidLoanValue(uint256)"));
    }
}
