// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {AddressPlan} from "./AddressPlan.sol";
import {HandoverPlan} from "./HandoverPlan.sol";
import {LaunchRows} from "./LaunchRows.sol";
// The planned contracts' types: importing them is what makes a check run from a
// fresh checkout (`forge script script/LaunchCheck.s.sol`) build their artifacts,
// which `codeIsThisBuild` reads. `isPlannedArtifact` names each one.
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {VaipakamDiamond} from "../../src/VaipakamDiamond.sol";
import {PositionNFT} from "../../src/PositionNFT.sol";
import {VaultBeacon} from "../../src/VaultBeacon.sol";
import {VaipakamTimelock} from "../../src/governance/VaipakamTimelock.sol";

/**
 * @title  LaunchAddressPlan — the launch check's read of the address plan (#4365)
 * @notice For each must-match row of `deployments/address-plan.json`, on the
 *         network the check runs on:
 *           - the address the deployment record names must be the plan's
 *             prediction for the namespace's plan caller. The prediction does
 *             not depend on the network, so a network that passes holds the
 *             same address as every other network that passes;
 *           - the runtime code at it must be this build's, immutables aside
 *             (a planned address no longer proves the code, CREATE3 being
 *             blind to it) and the compiler's metadata hash aside: that
 *             hash covers the folder the tree was built in, so the same
 *             source built on two machines carries two hashes.
 *         What the code comparison leaves out is read on its own: the vault
 *         proxy's creation code hash, which decides every user's vault
 *         address, must be the one the plan records for the namespace, and
 *         the position token and the vault beacon must name the recorded
 *         Diamond.
 *         A row whose launch list row (`launchRow`) the network declares not
 *         installed may be absent; a recorded one is still checked.
 *         The owner-made rows (the governance multisig) are compared with the
 *         address the plan records for them, the network's own taken from
 *         its handover record (`handoverKey`), since `addresses.json` names
 *         only the bootstrap admin, which the handover requires to differ.
 *
 *         A row it cannot judge (the namespace's plan caller or an owner-made
 *         address not recorded yet) is unknown, never a pass. A local node
 *         (chain 31337) has no plan to hold it to.
 */
library LaunchAddressPlan {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    /// @dev solc's metadata map up to its 32-byte hash: a 2-entry CBOR map, the
    ///      key "ipfs", a 34-byte value and the sha2-256 multihash prefix.
    bytes10 private constant IPFS_HASH_MARKER = 0xa2646970667358221220;
    /// @dev The map's next key, "solc", right behind the hash.
    bytes6 private constant SOLC_KEY = 0x64736f6c6343;

    struct Finding {
        string label;
        string status; // "ok", "differs" or "unknown"
        string detail;
    }

    /// @notice Every row's finding on this network, for the deployment
    ///         record `addressesJson` and the handover record `handoverJson`
    ///         (empty when the network has none yet).
    function check(string memory addressesJson, string memory handoverJson) internal view returns (Finding[] memory out) {
        string memory plan = _plan();
        string memory ns = AddressPlan.namespace();
        string memory callerText =
            _eq(ns, "local") ? "" : VM.parseJsonString(plan, string.concat(".namespaces.", ns, ".caller"));
        return checkAgainst(plan, addressesJson, handoverJson, ns, callerText);
    }

    /// @notice {check} with the namespace and its plan caller given: the
    ///         tests hold a record to a caller the committed plan does not
    ///         name yet.
    function checkAgainst(
        string memory plan,
        string memory addressesJson,
        string memory handoverJson,
        string memory ns,
        string memory callerText
    )
        internal
        view
        returns (Finding[] memory out)
    {
        uint256 rows = _count(plan, ".contracts");
        uint256 owned = _count(plan, ".ownerMade");
        out = new Finding[](rows + owned + 2);
        if (_eq(ns, "local")) {
            for (uint256 i; i < out.length; ++i) out[i] = Finding("local", "ok", "a local node has no address plan");
            return out;
        }
        for (uint256 i; i < rows; ++i) {
            out[i] = _row(plan, addressesJson, ns, callerText, string.concat(".contracts[", VM.toString(i), "]"));
        }
        for (uint256 i; i < owned; ++i) {
            out[rows + i] = _ownerMade(plan, handoverJson, ns, string.concat(".ownerMade[", VM.toString(i), "]"));
        }
        out[rows + owned] = _vaultProxyCode(plan, addressesJson, ns);
        out[rows + owned + 1] = _boundToDiamond(addressesJson);
    }

    /// @dev Two networks built in two folders hold two vault proxy creation
    ///      codes, equal but for the metadata hash, and would give one user
    ///      two vault addresses. So the beacon's own hash is held to the one
    ///      the plan records.
    function _vaultProxyCode(string memory plan, string memory addressesJson, string memory ns)
        private
        view
        returns (Finding memory f)
    {
        f = Finding("VaultProxyCode", "unknown", string.concat("no vault proxy code hash recorded for ", ns));
        string memory planned = VM.parseJsonString(plan, string.concat(".namespaces.", ns, ".vaultProxyInitCodeHash"));
        if (bytes(planned).length == 0) return f;
        (bool read, bytes32 live) =
            _word(HandoverPlan.readOptional(addressesJson, "vaultBeacon"), "PROXY_INIT_CODE_HASH()");
        if (!read) {
            f.detail = "the vault beacon's PROXY_INIT_CODE_HASH() was not read";
            return f;
        }
        f.status = live == VM.parseBytes32(planned) ? "ok" : "differs";
        f.detail = string.concat("live ", VM.toString(live), ", planned ", planned);
    }

    /// @dev The Diamond each satellite was built for is an immutable, so the
    ///      code comparison does not see it.
    function _boundToDiamond(string memory addressesJson) private view returns (Finding memory f) {
        f = Finding("SatelliteDiamond", "ok", "the position token and the vault beacon name the recorded Diamond");
        bytes32 diamond = bytes32(uint256(uint160(HandoverPlan.readOptional(addressesJson, "diamond"))));
        string[2] memory keys = ["positionNFT", "vaultBeacon"];
        for (uint256 i; i < keys.length; ++i) {
            (bool read, bytes32 named) = _word(HandoverPlan.readOptional(addressesJson, keys[i]), "diamond()");
            if (!read || diamond == bytes32(0)) {
                f.status = "unknown";
                f.detail = string.concat(keys[i], ": the Diamond it names was not read");
            } else if (named != diamond) {
                return Finding(f.label, "differs", string.concat(keys[i], " names another Diamond"));
            }
        }
    }

    /// @dev One word answered by `sig` at `at`; `read` is false when nothing
    ///      answers there.
    function _word(address at, string memory sig) private view returns (bool read, bytes32 word) {
        (bool ok, bytes memory ret) = at.staticcall(abi.encodeWithSignature(sig));
        read = ok && ret.length == 32;
        if (read) word = abi.decode(ret, (bytes32));
    }

    /// @notice The worst status of `findings`: differs over unknown over ok.
    function status(Finding[] memory findings) internal pure returns (string memory s) {
        s = "ok";
        for (uint256 i; i < findings.length; ++i) {
            if (_eq(findings[i].status, "differs")) return "differs";
            if (_eq(findings[i].status, "unknown")) s = "unknown";
        }
    }

    /// @notice A plan row names an artifact this library does not import, so a
    ///         check from a fresh checkout would not have built it.
    error ArtifactNotImported(string artifact);

    /// @notice Whether `artifact` is one of the planned contracts this library
    ///         imports (and so builds). A plan row naming any other is refused
    ///         rather than read from whatever `out/` happens to hold.
    function isPlannedArtifact(string memory artifact) internal pure returns (bool) {
        bytes32 h = keccak256(bytes(artifact));
        return h == keccak256(bytes(type(VaipakamDiamond).name)) || h == keccak256(bytes(type(PositionNFT).name))
            || h == keccak256(bytes(type(VaultBeacon).name)) || h == keccak256(bytes(type(VaipakamTimelock).name))
            || h == keccak256(bytes(type(ERC1967Proxy).name));
    }

    /// @notice Whether the runtime code at `at` is `artifact`'s in this
    ///         build, with the bytes the artifact leaves for immutables and
    ///         each metadata hash ({sameButMetadataHash}) ignored on both sides.
    function codeIsThisBuild(address at, string memory artifact) internal view returns (bool) {
        if (!isPlannedArtifact(artifact)) revert ArtifactNotImported(artifact);
        bytes memory built = VM.getDeployedCode(artifact);
        bytes memory live = at.code;
        if (live.length != built.length) return false;
        string memory art = _artifact(artifact);
        string memory refs = ".deployedBytecode.immutableReferences";
        if (VM.keyExistsJson(art, refs)) {
            string[] memory ids = VM.parseJsonKeys(art, refs);
            for (uint256 k; k < ids.length; ++k) {
                string memory base = string.concat(refs, ".", ids[k]);
                for (uint256 j;; ++j) {
                    string memory entry = string.concat(base, "[", VM.toString(j), "]");
                    if (!VM.keyExistsJson(art, entry)) break;
                    uint256 start = VM.parseJsonUint(art, string.concat(entry, ".start"));
                    uint256 len = VM.parseJsonUint(art, string.concat(entry, ".length"));
                    for (uint256 b = start; b < start + len; ++b) {
                        live[b] = 0;
                        built[b] = 0;
                    }
                }
            }
        }
        return sameButMetadataHash(built, live);
    }

    /// @notice Whether `live` is `built` byte for byte, except the 32 bytes of
    ///         each metadata hash. solc hashes its settings into them, and
    ///         forge's import map names the build folder there. Only bytes
    ///         where `built` itself carries solc's metadata marker are left
    ///         out, the marker around them must match too, and a contract
    ///         whose code embeds another carries more than one.
    function sameButMetadataHash(bytes memory built, bytes memory live) internal pure returns (bool) {
        if (live.length != built.length) return false;
        uint256 n = built.length;
        uint256 hashAt = type(uint256).max;
        for (uint256 i; i < n; ++i) {
            if (built[i] == IPFS_HASH_MARKER[0] && _metadataAt(built, i)) hashAt = i + IPFS_HASH_MARKER.length;
            // The hash's own 32 bytes; everything around them is compared.
            if (i >= hashAt && i - hashAt < 32) continue;
            if (live[i] != built[i]) return false;
        }
        return true;
    }

    /// @dev Whether solc's metadata map starts at `i`, its hash followed by
    ///      the next key.
    function _metadataAt(bytes memory code, uint256 i) private pure returns (bool) {
        uint256 key = i + IPFS_HASH_MARKER.length + 32;
        if (key + SOLC_KEY.length > code.length) return false;
        for (uint256 k; k < IPFS_HASH_MARKER.length; ++k) {
            if (code[i + k] != IPFS_HASH_MARKER[k]) return false;
        }
        for (uint256 k; k < SOLC_KEY.length; ++k) {
            if (code[key + k] != SOLC_KEY[k]) return false;
        }
        return true;
    }

    function _row(
        string memory plan,
        string memory addressesJson,
        string memory ns,
        string memory callerText,
        string memory row
    ) private view returns (Finding memory f) {
        f.label = VM.parseJsonString(plan, string.concat(row, ".label"));
        if (!VM.parseJsonBool(plan, string.concat(row, ".mustMatch"))) {
            return Finding(f.label, "ok", "allowed to differ");
        }
        if (bytes(callerText).length == 0) {
            return Finding(f.label, "unknown", string.concat("no plan caller recorded for ", ns));
        }
        address planCaller = VM.parseAddress(callerText);
        string memory key = VM.parseJsonString(plan, string.concat(row, ".key"));
        string memory canonicalKey = string.concat(row, ".canonicalKey");
        if (_canonicalVpfi() && VM.keyExistsJson(plan, canonicalKey)) key = VM.parseJsonString(plan, canonicalKey);
        address recorded = HandoverPlan.readOptional(addressesJson, key);
        if (recorded == address(0) && _declaredNotInstalled(plan, addressesJson, row)) {
            return Finding(f.label, "ok", "not installed on this network (declared)");
        }
        address predicted = AddressPlan.predictOffline(planCaller, AddressPlan.salt(ns, f.label));
        if (recorded != predicted) {
            return Finding(f.label, "differs", string.concat("recorded ", VM.toString(recorded), ", planned ", VM.toString(predicted)));
        }
        string memory artifact = VM.parseJsonString(plan, string.concat(row, ".artifact"));
        if (!codeIsThisBuild(predicted, artifact)) {
            return Finding(f.label, "differs", string.concat("the code at ", VM.toString(predicted), " is not this build's ", artifact));
        }
        return Finding(f.label, "ok", VM.toString(predicted));
    }

    function _ownerMade(string memory plan, string memory handoverJson, string memory ns, string memory row)
        private
        view
        returns (Finding memory f)
    {
        f.label = VM.parseJsonString(plan, string.concat(row, ".label"));
        // The owner-made address is the mainnets' one. Testnets need no
        // same-address multisig and are never compared against it, whether
        // or not the mainnet address is recorded yet.
        if (!_eq(ns, "mainnet")) return Finding(f.label, "ok", "not planned on testnets");
        string memory planned = VM.parseJsonString(plan, string.concat(row, ".address"));
        if (bytes(planned).length == 0) {
            return Finding(f.label, "unknown", "no address recorded in the plan");
        }
        string memory field = string.concat(".", VM.parseJsonString(plan, string.concat(row, ".handoverKey")));
        if (bytes(handoverJson).length == 0 || !VM.keyExistsJson(handoverJson, field)) {
            return Finding(f.label, "unknown", "no handover record names it on this network");
        }
        address recorded = VM.parseJsonAddress(handoverJson, field);
        address want = VM.parseAddress(planned);
        return recorded == want
            ? Finding(f.label, "ok", planned)
            : Finding(f.label, "differs", string.concat("recorded ", VM.toString(recorded), ", planned ", planned));
    }

    /// @dev Whether the network's `addresses.json` declares not installed
    ///      the launch list row `row` belongs to.
    function _declaredNotInstalled(string memory plan, string memory addressesJson, string memory row)
        private
        view
        returns (bool)
    {
        string memory launchRow = string.concat(row, ".launchRow");
        return VM.keyExistsJson(plan, launchRow)
            && LaunchRows.declares(addressesJson, VM.parseJsonString(plan, launchRow));
    }

    /// @dev The canonical VPFI networks record the token under its own key.
    function _canonicalVpfi() private view returns (bool) {
        return block.chainid == 8453 || block.chainid == 84532;
    }

    function _count(string memory json, string memory arr) private view returns (uint256 n) {
        while (VM.keyExistsJson(json, string.concat(arr, "[", VM.toString(n), "]"))) ++n;
    }

    function _artifact(string memory name) private view returns (string memory) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return VM.readFile(string.concat(VM.projectRoot(), "/out/", name, ".sol/", name, ".json"));
    }

    function _plan() private view returns (string memory) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return VM.readFile(string.concat(VM.projectRoot(), "/", AddressPlan.PLAN_PATH));
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
