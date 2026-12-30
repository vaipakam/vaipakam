// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IOutflowLimitConfig} from "../../src/interfaces/IOutflowLimitConfig.sol";
import {OracleAdminFacet} from "../../src/facets/OracleAdminFacet.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {MockOutflowLimitConfig} from "../mocks/MockOutflowLimitConfig.sol";
import {MockProtocolRegistry} from "../mocks/MockProtocolRegistry.sol";

/// @notice TEST CONVENIENCE ONLY — gives a suite that is not about the
///         withdrawal limit (#3206) a limit that binds: the threshold and both
///         rooms in the unit of account (1e18), a 24-hour wait and refill.
library LibTestOutflowLimit {
    function set(address diamond, uint128 threshold, uint128 vaultCap, uint128 platformCap) internal {
        MockOutflowLimitConfig cfg = new MockOutflowLimitConfig();
        cfg.set(
            IOutflowLimitConfig.Limits({
                threshold: threshold,
                delay: 24 hours,
                vaultCap: vaultCap,
                vaultRefill: 24 hours,
                platformCap: platformCap,
                platformRefill: 24 hours,
                nftCap: 20,
                nftRefill: 24 hours,
                numeraire: bytes32("usd"),
                lastWait: 48 hours
            })
        );
        point(diamond, address(cfg));
    }

    /// @notice Name `config` as the withdrawal settings contract, the way the
    ///         registry's owner does. Zero names none.
    function point(address diamond, address config) internal {
        MockProtocolRegistry(OracleAdminFacet(diamond).getProtocolRegistry()).setPointer(
            RegistryKeys.OUTFLOW_LIMIT, config
        );
    }

    /// @notice Change only the every-account withdrawal delay in the settings
    ///         the Diamond reads; every other figure stays.
    function setDelay(address diamond, uint64 delay) internal {
        MockOutflowLimitConfig cfg = MockOutflowLimitConfig(
            MockProtocolRegistry(OracleAdminFacet(diamond).getProtocolRegistry()).pointer(RegistryKeys.OUTFLOW_LIMIT)
        );
        IOutflowLimitConfig.Limits memory l = cfg.limits();
        l.delay = delay;
        cfg.set(l);
    }
}
