// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";

/// @dev The Diamond reads the launch rows need. Declared here so the row
///      rules depend on the Diamond's public surface only.
interface ILaunchRowsDiamond {
    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFIToken() external view returns (address);
    function getCrossChainMessenger() external view returns (address);
    function getBuybackRemittanceReceiver() external view returns (address);
    function getRewardRole() external view returns (uint8);
    function getInteractionCurrentDay() external view returns (uint256 day, bool active);
    function getProtocolRegistry() external view returns (address);
    function getFlashLendingConfig()
        external
        view
        returns (bool enabled, uint16 minFeeBps, uint16 maxFeeBps, uint8 maxSources);
    function getInternalMatchConfigBundle()
        external
        view
        returns (bool enabled, uint256 externalLiquidationPriorityWindowBps, uint256 internalMatchIncentivePerLegBps);
}

/// @dev The protocol registry's pointer read.
interface ILaunchRowsRegistry {
    function pointer(bytes32 key) external view returns (address);
}

/**
 * @title LaunchRows
 * @notice How each launch list row (#3824) is read on a chain, and how a
 *         chain's `addresses.json` declares a row not installed.
 *
 * @dev One rule per row, read from the live chain. A read that reverts,
 *      returns a malformed answer or finds a half state is `Unknown`, never
 *      one of the states: unknown is never a pass. A row with no on-chain
 *      read yet ({provable} false) always reads `Unknown` and says why.
 *
 *      The declaration (`notInstalled`, a list of row ids in
 *      `addresses.json`) is written by `RecordLaunchList.s.sol` from the
 *      launch list and only where the chain proves the row not installed;
 *      `HandoverPlan` and `Launch.s.sol` read it to know which contracts a
 *      chain need not carry. {LaunchListCheck} compares the declaration,
 *      the list and the chain.
 */
library LaunchRows {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    string internal constant PLATFORM_TOKEN_AND_TRANSPORT = "platform-token-and-transport";
    string internal constant BACKSTOP = "backstop";
    string internal constant RATE_REFERENCE = "rate-reference";
    string internal constant FLOATING_RATE_LOANS = "floating-rate-loans";
    string internal constant FLASH_LENDING = "flash-lending";
    string internal constant INTERNAL_MATCH = "internal-match";

    /// @dev `getRewardRole()`'s Unconfigured value (Canonical 0, Mirror 1,
    ///      Unconfigured 2, Detached 3).
    uint8 private constant REWARD_ROLE_UNCONFIGURED = 2;
    uint256 private constant PROBE_GAS = 200_000;

    /// @notice What the chain shows for a row.
    enum Observed {
        Unknown,
        On,
        Off,
        NotInstalled
    }

    /// @notice Whether `id` is a row this library knows how to read.
    function known(string memory id) internal pure returns (bool) {
        return _eq(id, PLATFORM_TOKEN_AND_TRANSPORT) || _eq(id, BACKSTOP) || _eq(id, RATE_REFERENCE)
            || _eq(id, FLOATING_RATE_LOANS) || _eq(id, FLASH_LENDING) || _eq(id, INTERNAL_MATCH);
    }

    /// @notice Whether `id` has an on-chain read today. Only a provable row
    ///         may be declared not installed.
    function provable(string memory id) internal pure returns (bool) {
        return _eq(id, PLATFORM_TOKEN_AND_TRANSPORT) || _eq(id, RATE_REFERENCE);
    }

    /// @notice The state the chain shows for row `id`, and what was read.
    function read(string memory id, address diamond) internal view returns (Observed, string memory) {
        if (diamond.code.length == 0) return (Observed.Unknown, "no code at the Diamond");
        if (_eq(id, PLATFORM_TOKEN_AND_TRANSPORT)) return _platformToken(diamond);
        if (_eq(id, RATE_REFERENCE)) return _rateReference(diamond);
        if (_eq(id, BACKSTOP)) {
            return (Observed.Unknown, "the Diamond exposes no read of the backstop switches yet");
        }
        if (_eq(id, FLOATING_RATE_LOANS)) {
            return (Observed.Unknown, "the floating-rate switch is not built yet (it ships with the floating core)");
        }
        if (_eq(id, FLASH_LENDING)) {
            return _switch(
                diamond, abi.encodeCall(ILaunchRowsDiamond.getFlashLendingConfig, ()), 128, "flash lending switch"
            );
        }
        if (_eq(id, INTERNAL_MATCH)) {
            return _switch(
                diamond, abi.encodeCall(ILaunchRowsDiamond.getInternalMatchConfigBundle, ()), 96, "internal match switch"
            );
        }
        return (Observed.Unknown, "no such launch list row");
    }

    /// @notice Whether `addresses.json` declares row `id` not installed.
    /// @dev An absent `notInstalled` key declares nothing. A present key that
    ///      is not a list of strings reverts rather than reading as empty.
    function declares(string memory addressesJson, string memory id) internal view returns (bool) {
        string[] memory ids = declared(addressesJson);
        for (uint256 i; i < ids.length; ++i) {
            if (_eq(ids[i], id)) return true;
        }
        return false;
    }

    /// @notice Every row id `addresses.json` declares not installed.
    function declared(string memory addressesJson) internal view returns (string[] memory ids) {
        if (!CHEATS.keyExistsJson(addressesJson, ".notInstalled")) return new string[](0);
        ids = CHEATS.parseJsonStringArray(addressesJson, ".notInstalled");
    }

    // ── Row rules ───────────────────────────────────────────────────────

    /// @dev Not installed: no platform token, no cross-network messenger,
    ///      no buyback receiver, reward role Unconfigured, reward clock not
    ///      started. On: a token and a messenger, and a reward role that is
    ///      Canonical or Mirror. Anything else is a half state.
    function _platformToken(address diamond) private view returns (Observed, string memory) {
        (bool okT, address token) = _addr(diamond, abi.encodeCall(ILaunchRowsDiamond.getVPFIToken, ()));
        (bool okM, address messenger) = _addr(diamond, abi.encodeCall(ILaunchRowsDiamond.getCrossChainMessenger, ()));
        (bool okB, address buyback) =
            _addr(diamond, abi.encodeCall(ILaunchRowsDiamond.getBuybackRemittanceReceiver, ()));
        (bool okR, uint8 role) = _role(diamond);
        (bool okC, bool clockActive) = _clock(diamond);
        if (!(okT && okM && okB && okR && okC)) {
            return (Observed.Unknown, "a platform token read reverted or returned a malformed answer");
        }
        if (token == address(0) && messenger == address(0) && buyback == address(0)
                && role == REWARD_ROLE_UNCONFIGURED && !clockActive) {
            return (Observed.NotInstalled, "no token, messenger or buyback receiver; rewards Unconfigured, clock not started");
        }
        if (token != address(0) && messenger != address(0) && role < REWARD_ROLE_UNCONFIGURED) {
            return (Observed.On, "token, messenger and reward role are set");
        }
        return (
            Observed.Unknown,
            string.concat(
                "half installed:",
                token == address(0) ? " no token;" : " token set;",
                messenger == address(0) ? " no messenger;" : " messenger set;",
                buyback == address(0) ? " no buyback receiver;" : " buyback receiver set;",
                role == REWARD_ROLE_UNCONFIGURED ? " rewards Unconfigured;" : " reward role set;",
                clockActive ? " reward clock started" : " reward clock not started"
            )
        );
    }

    /// @dev The registry's RATE_REFERENCE pointer: zero is not installed,
    ///      a contract is on, an address with no code is unknown.
    function _rateReference(address diamond) private view returns (Observed, string memory) {
        (bool okR, address registry) = _addr(diamond, abi.encodeCall(ILaunchRowsDiamond.getProtocolRegistry, ()));
        if (!okR || registry.code.length == 0) return (Observed.Unknown, "the protocol registry is unreadable");
        (bool okP, address ref) =
            _addr(registry, abi.encodeCall(ILaunchRowsRegistry.pointer, (RegistryKeys.RATE_REFERENCE)));
        if (!okP) return (Observed.Unknown, "the registry's RATE_REFERENCE pointer is unreadable");
        if (ref == address(0)) return (Observed.NotInstalled, "the registry names no rate reference");
        if (ref.code.length == 0) return (Observed.Unknown, "the registry names a rate reference with no code");
        return (Observed.On, string.concat("the registry names rate reference ", CHEATS.toString(ref)));
    }

    /// @dev A Diamond switch read as the first word of a settings getter
    ///      returning `retLen` bytes: true is on, false is off. A revert
    ///      (the getter not routed), a short answer or a first word that is
    ///      not a bool is unknown, never off.
    function _switch(address diamond, bytes memory call, uint256 retLen, string memory what)
        private
        view
        returns (Observed, string memory)
    {
        (bool ok, bytes memory ret) = diamond.staticcall{gas: PROBE_GAS}(call);
        if (!ok || ret.length != retLen) {
            return (Observed.Unknown, string.concat("the ", what, " is unreadable"));
        }
        uint256 w = uint256(bytes32(ret));
        if (w > 1) return (Observed.Unknown, string.concat("the ", what, " read is malformed"));
        return w == 1
            ? (Observed.On, string.concat("the ", what, " is on"))
            : (Observed.Off, string.concat("the ", what, " is off"));
    }

    // ── Probes ──────────────────────────────────────────────────────────

    function _addr(address target, bytes memory call) private view returns (bool, address) {
        (bool ok, bytes memory ret) = target.staticcall{gas: PROBE_GAS}(call);
        if (!ok || ret.length != 32) return (false, address(0));
        uint256 w = abi.decode(ret, (uint256));
        if (w >> 160 != 0) return (false, address(0));
        return (true, address(uint160(w)));
    }

    function _role(address diamond) private view returns (bool, uint8) {
        (bool ok, bytes memory ret) =
            diamond.staticcall{gas: PROBE_GAS}(abi.encodeCall(ILaunchRowsDiamond.getRewardRole, ()));
        if (!ok || ret.length != 32) return (false, 0);
        uint256 w = abi.decode(ret, (uint256));
        if (w > 3) return (false, 0);
        return (true, uint8(w));
    }

    function _clock(address diamond) private view returns (bool, bool) {
        (bool ok, bytes memory ret) =
            diamond.staticcall{gas: PROBE_GAS}(abi.encodeCall(ILaunchRowsDiamond.getInteractionCurrentDay, ()));
        if (!ok || ret.length != 64) return (false, false);
        (, uint256 active) = abi.decode(ret, (uint256, uint256));
        if (active > 1) return (false, false);
        return (true, active == 1);
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
