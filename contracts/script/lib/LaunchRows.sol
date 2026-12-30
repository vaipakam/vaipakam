// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";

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
    function getVaultBeacon() external view returns (address);
    function getFlashLendingConfig()
        external
        view
        returns (bool enabled, uint16 minFeeBps, uint16 maxFeeBps, uint8 maxSources);
    function getInternalMatchConfigBundle()
        external
        view
        returns (
            bool enabled,
            uint256 externalLiquidationPriorityWindowBps,
            uint256 internalMatchIncentivePerLegBps,
            bool internalMatchIncentiveSet
        );
    function basketRoutesCarried() external view returns (uint256 routes);
    function basketsEnabled() external view returns (bool);
    function graceSaleEnabled() external view returns (bool);
    function lastResortHoldRule() external view returns (uint8);
}

/// @dev The vault code reads of the vault rows: the beacon's current
///      implementation, its ledger code and that code's rules.
interface ILaunchRowsVaultCode {
    function implementation() external view returns (address);
    // forge-lint: disable-next-line(mixed-case-function)
    function LEDGER() external view returns (address);
    // forge-lint: disable-next-line(mixed-case-function)
    function COLLATERAL_TERMS_RULE() external view returns (uint8);
    // forge-lint: disable-next-line(mixed-case-function)
    function RENEWAL_TERMS_RULE() external view returns (uint8);
    // forge-lint: disable-next-line(mixed-case-function)
    function LIEN_INCREASE_RULE() external view returns (uint8);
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
    string internal constant RATE_REFERENCE = "rate-reference";
    string internal constant FLASH_LENDING = "flash-lending";
    string internal constant INTERNAL_MATCH = "internal-match";
    string internal constant VAULT_SIGNED_COLLATERAL = "vault-signed-collateral";
    /// @dev The vault code's collateral terms rule that binds every
    ///      collateral lien to the owner's signed terms (a later #3379 B3 step).
    uint8 private constant COLLATERAL_TERMS_ALL_SIGNED = 2;
    string internal constant VAULT_SIGNED_RENEWALS = "vault-signed-renewals";
    /// @dev The vault code's renewal terms rule that applies the owner's
    ///      signed renewal terms to every renewal (#3379 B3 part 2c-3b).
    uint8 private constant RENEWAL_TERMS_BOUND = 1;
    string internal constant VAULT_LIEN_INCREASES = "vault-lien-increases";
    /// @dev The vault code's lien increase rule: every increase authorized
    ///      and covered by free balance, auction holds recorded (#3379 B3).
    uint8 private constant LIEN_INCREASES_AUTHORIZED = 1;
    string internal constant BASKET_LOANS_COMPLETE = "basket-loans-complete";
    /// @dev What an open basket loan needs for the row, one bit each, in
    ///      the order {_basketRouteName} names them. The Diamond's
    ///      `basketRoutesCarried()` sets a route's bit once that route works
    ///      on a basket (#4537, BasketCollateralDesign section 3.9).
    uint256 private constant BASKET_ROUTES = 10;
    string internal constant GRACE_SALES = "grace-sales";
    /// @dev The last resort of a loan whose price source ended (#3640) waits
    ///      while a move to a new source is announced (#3437): rule 1 or more.
    string internal constant LAST_RESORT_HOLD = "last-resort-hold";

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
        return _eq(id, PLATFORM_TOKEN_AND_TRANSPORT) || _eq(id, RATE_REFERENCE)
            || _eq(id, FLASH_LENDING) || _eq(id, INTERNAL_MATCH) || _eq(id, VAULT_SIGNED_COLLATERAL)
            || _eq(id, VAULT_SIGNED_RENEWALS) || _eq(id, BASKET_LOANS_COMPLETE)
            || _eq(id, GRACE_SALES) || _eq(id, VAULT_LIEN_INCREASES) || _eq(id, LAST_RESORT_HOLD);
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
        if (_eq(id, VAULT_SIGNED_COLLATERAL)) return _vaultSignedCollateral(diamond);
        if (_eq(id, VAULT_SIGNED_RENEWALS)) return _vaultSignedRenewals(diamond);
        if (_eq(id, VAULT_LIEN_INCREASES)) return _vaultLienIncreases(diamond);
        if (_eq(id, BASKET_LOANS_COMPLETE)) return _basketLoansComplete(diamond);
        if (_eq(id, LAST_RESORT_HOLD)) return _lastResortHold(diamond);
        if (_eq(id, GRACE_SALES)) {
            return _switch(diamond, abi.encodeCall(ILaunchRowsDiamond.graceSaleEnabled, ()), 32, "grace sale switch");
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

    /// @dev Every collateral lien is bound to its owner's signed terms: rule
    ///      2 or more ({_vaultRule}).
    function _vaultSignedCollateral(address diamond) private view returns (Observed, string memory) {
        return _vaultRule(
            diamond, ILaunchRowsVaultCode.COLLATERAL_TERMS_RULE.selector, COLLATERAL_TERMS_ALL_SIGNED, "collateral terms"
        );
    }

    /// @dev Every renewal of a lending balance is bound to its owner's signed
    ///      renewal terms: rule 1 or more ({_vaultRule}).
    function _vaultSignedRenewals(address diamond) private view returns (Observed, string memory) {
        return _vaultRule(
            diamond, ILaunchRowsVaultCode.RENEWAL_TERMS_RULE.selector, RENEWAL_TERMS_BOUND, "renewal terms"
        );
    }

    /// @dev Every lien increase is authorized and covered: rule 1 or more
    ///      ({_vaultRule}).
    function _vaultLienIncreases(address diamond) private view returns (Observed, string memory) {
        return _vaultRule(
            diamond, ILaunchRowsVaultCode.LIEN_INCREASE_RULE.selector, LIEN_INCREASES_AUTHORIZED, "lien increase"
        );
    }

    /// @dev The vault beacon's current implementation, its ledger code and
    ///      the `name` rule that code states: `onFrom` or more is on, below
    ///      it off. Ledger code that states no such rule does not apply it,
    ///      so it reads off. A beacon, implementation or ledger that cannot
    ///      be read, or a rule that is not a small number, is unknown.
    function _vaultRule(address diamond, bytes4 rule_, uint8 onFrom, string memory name)
        private
        view
        returns (Observed, string memory)
    {
        (bool okB, address beacon) = _addr(diamond, abi.encodeCall(ILaunchRowsDiamond.getVaultBeacon, ()));
        if (!okB || beacon.code.length == 0) return (Observed.Unknown, "the vault beacon is unreadable");
        (bool okI, address impl) = _addr(beacon, abi.encodeCall(ILaunchRowsVaultCode.implementation, ()));
        if (!okI || impl.code.length == 0) return (Observed.Unknown, "the vault implementation is unreadable");
        (bool okL, address ledger) = _addr(impl, abi.encodeCall(ILaunchRowsVaultCode.LEDGER, ()));
        if (!okL || ledger.code.length == 0) return (Observed.Unknown, "the vault ledger code is unreadable");
        (bool ok, bytes memory ret) = ledger.staticcall{gas: PROBE_GAS}(abi.encodeWithSelector(rule_));
        if (!ok) return (Observed.Off, string.concat("the vault ledger code states no ", name, " rule"));
        string memory malformed = string.concat("the vault ", name, " rule read is malformed");
        if (ret.length != 32) return (Observed.Unknown, malformed);
        uint256 rule = abi.decode(ret, (uint256));
        if (rule > type(uint8).max) return (Observed.Unknown, malformed);
        string memory what = string.concat("the vault ", name, " rule is ", CHEATS.toString(rule));
        return rule >= onFrom ? (Observed.On, what) : (Observed.Off, what);
    }

    /// @dev The Diamond's `lastResortHoldRule()`: 1 or more is on, 0 is off. A
    ///      Diamond that does not route the getter states no rule and reads
    ///      off. Any other revert, or an answer that is not a small number, is
    ///      unknown.
    function _lastResortHold(address diamond) private view returns (Observed, string memory) {
        (bool ok, bytes memory ret) =
            diamond.staticcall{gas: PROBE_GAS}(abi.encodeCall(ILaunchRowsDiamond.lastResortHoldRule, ()));
        if (!ok) {
            if (ret.length != 4 || bytes4(ret) != VaipakamDiamond.FunctionDoesNotExist.selector) {
                return (Observed.Unknown, "the last resort hold rule is unreadable");
            }
            return (Observed.Off, "the Diamond states no last resort hold rule");
        }
        if (ret.length != 32 || uint256(bytes32(ret)) > type(uint8).max) {
            return (Observed.Unknown, "the last resort hold rule read is malformed");
        }
        return uint256(bytes32(ret)) != 0
            ? (Observed.On, "the last resort waits for an announced move")
            : (Observed.Off, "the last resort hold rule is 0");
    }

    /// @dev Every step in {_basketRouteName} works on a basket loan: the
    ///      Diamond's `basketRoutesCarried()` has all their bits set. One
    ///      missing reads off, and the detail names each one missing. A
    ///      Diamond that does not route the getter (its fallback's
    ///      `FunctionDoesNotExist()`) states none, so it reads off too. Any
    ///      other revert, or an answer that is not one word, is unknown.
    ///
    ///      The basket switch may be on only once every step is carried, so
    ///      off is read only with the switch off. The switch on with a step
    ///      missing is a half state: unknown, which agrees with no
    ///      expectation on any network. A switch that cannot be read is
    ///      unknown too, whatever the steps say.
    function _basketLoansComplete(address diamond) private view returns (Observed, string memory) {
        (Observed routes, string memory what) = _basketRoutes(diamond);
        if (routes == Observed.Unknown) return (routes, what);
        (Observed on, string memory switch_) =
            _switch(diamond, abi.encodeCall(ILaunchRowsDiamond.basketsEnabled, ()), 32, "basket switch");
        what = string.concat(switch_, "; ", what);
        if (on == Observed.Unknown || (on == Observed.On && routes == Observed.Off)) return (Observed.Unknown, what);
        return (routes, what);
    }

    /// @dev Which steps {_basketLoansComplete} finds carried.
    function _basketRoutes(address diamond) private view returns (Observed, string memory) {
        (bool ok, bytes memory ret) =
            diamond.staticcall{gas: PROBE_GAS}(abi.encodeCall(ILaunchRowsDiamond.basketRoutesCarried, ()));
        if (!ok) {
            if (ret.length != 4 || bytes4(ret) != VaipakamDiamond.FunctionDoesNotExist.selector) {
                return (Observed.Unknown, "the basket routes are unreadable");
            }
            return (Observed.Off, "the Diamond states no basket routes");
        }
        if (ret.length != 32) return (Observed.Unknown, "the basket routes read is malformed");
        uint256 carried = abi.decode(ret, (uint256));
        string memory missing;
        for (uint256 i; i < BASKET_ROUTES; ++i) {
            if (carried & (1 << i) == 0) missing = string.concat(missing, " ", _basketRouteName(i), ";");
        }
        return bytes(missing).length == 0
            ? (Observed.On, "every step and public read of an open basket loan is carried")
            : (Observed.Off, string.concat("not carried on a basket loan:", missing));
    }

    /// @dev The route bit `i` of `basketRoutesCarried()` stands for.
    function _basketRouteName(uint256 i) private pure returns (string memory) {
        if (i == 0) return "full repayment";
        if (i == 1) return "partial repayment";
        if (i == 2) return "adding collateral by hand";
        if (i == 3) return "partial withdrawal";
        if (i == 4) return "preclose";
        if (i == 5) return "the lender's direct sale";
        if (i == 6) return "the lender's listed sale";
        if (i == 7) return "payments from the reserve";
        if (i == 8) return "the public reads";
        return "a later asset's sale range, and a liquidation's form chosen before the sale";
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
