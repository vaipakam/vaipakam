// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm, VmSafe} from "forge-std/Vm.sol";
import {AddressPlanFactory} from "../../src/deploy/AddressPlanFactory.sol";
import {Signer, Signers} from "./Signers.sol";
import {Deployments} from "./Deployments.sol";

/**
 * @title  AddressPlan — deploying the contracts that sit at one address everywhere (#4365)
 * @notice The deploy scripts' one way to deploy a row of
 *         `deployments/address-plan.json`: through {AddressPlanFactory}
 *         (CREATE3), as the plan caller, at the salt the plan gives. The
 *         address then depends only on the factory, the plan caller and the
 *         salt, so it is the same on every network of a namespace whatever the
 *         contract's constructor arguments are there.
 *
 *         salt = keccak256(abi.encode("vaipakam", namespace, label, version)).
 *         The namespace is `mainnet` on the plan's mainnet chain ids and
 *         `testnet` elsewhere, so a testnet address never equals a mainnet
 *         one. On a local node (chain 31337) the namespace is `local` and the
 *         salt also carries the plan caller's nonce, so a node or a test can
 *         deploy the same row more than once; a local address is never
 *         launch-checked.
 *
 *         The plan caller is the role `PLAN_CALLER` (a cold key that holds no
 *         role and is used only here). On a production chain it is required
 *         and must not be the deployer; elsewhere it falls back to the
 *         deployer.
 *
 * @dev    The factory is deployed through the standard keyless CREATE2
 *         deployer at the plan's fixed salt, by whoever sends the first
 *         planned deploy on a network; its address is the same on every
 *         network and is recorded in the plan, which {factory} checks.
 */
library AddressPlan {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @dev The plan file, relative to the project root.
    string internal constant PLAN_PATH = "deployments/address-plan.json";
    /// @dev The standard keyless CREATE2 deployer: input = salt ++ creation code.
    address internal constant KEYLESS_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    /// @dev The keyless deployer's runtime code, etched on a local test EVM
    ///      that lacks it (a real network and Anvil already carry it).
    bytes internal constant KEYLESS_DEPLOYER_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
    /// @dev The factory's fixed salt on the keyless deployer
    ///      ("vaipakam.address-plan.factory.v1").
    bytes32 internal constant FACTORY_SALT = 0x76616970616b616d2e616464726573732d706c616e2e666163746f72792e7631;

    /// @notice Where the factory sits on every network: the keyless
    ///         deployer's CREATE2 address for this build's factory code.
    function factoryAddress() internal view returns (address) {
        bytes32 codeHash = keccak256(VM.getCode(type(AddressPlanFactory).name));
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), KEYLESS_DEPLOYER, FACTORY_SALT, codeHash))))
        );
    }

    /// @notice The namespace of this network: `mainnet`, `testnet` or `local`.
    function namespace() internal view returns (string memory) {
        if (block.chainid == 31337) return "local";
        uint256[] memory mainnets = VM.parseJsonUintArray(_plan(), ".mainnetChainIds");
        for (uint256 i; i < mainnets.length; ++i) {
            if (mainnets[i] == block.chainid) return "mainnet";
        }
        return "testnet";
    }

    /// @notice The salt for `label` in `ns` at the plan's version. Reverts
    ///         when the plan has no such row.
    function salt(string memory ns, string memory label) internal view returns (bytes32) {
        string memory row = _rowPath(label);
        uint256 version = VM.parseJsonUint(_plan(), string.concat(row, ".versions.", _versionNamespace(ns)));
        return keccak256(abi.encode("vaipakam", ns, label, version));
    }

    /// @notice Where `caller`'s row `label` sits in namespace `ns`.
    function predict(address caller, string memory ns, string memory label) internal view returns (address) {
        return AddressPlanFactory(factoryAddress()).predict(caller, salt(ns, label));
    }

    /// @notice {predict} computed here, without calling the factory: where
    ///         the plan's recorded factory puts `caller`'s contract for
    ///         `salt_`. The launch check uses it, so a network whose factory
    ///         is missing still gets an answer.
    function predictOffline(address caller_, bytes32 salt_) internal view returns (address) {
        address factory = VM.parseJsonAddress(_plan(), ".factory");
        bytes32 guarded = keccak256(abi.encode(caller_, salt_));
        bytes32 proxyCodeHash = keccak256(hex"67363d3d37363d34f03d5260086018f3");
        address proxy = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), factory, guarded, proxyCodeHash))))
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", proxy, hex"01")))));
    }

    /// @notice The plan caller for a deploy whose everyday signer is
    ///         `deployer`: the `PLAN_CALLER` role when the run carries one,
    ///         else the deployer. A production chain requires the role and
    ///         refuses it equal to the deployer.
    function caller(Signer memory deployer) internal view returns (Signer memory s) {
        s = Signers.roleOr("PLAN_CALLER");
        // A test may stand in for a production chain with the deploy key alone
        // (it sends nothing); a real run never does.
        bool production =
            Deployments.requiresProductionGovernance() && !VM.isContext(VmSafe.ForgeContext.TestGroup);
        if (s.addr == address(0)) {
            require(!production, "AddressPlan: a production chain needs PLAN_CALLER (the cold plan key) for the same-address deploys");
            s = deployer;
        } else if (production) {
            require(s.addr != deployer.addr, "AddressPlan: PLAN_CALLER must not be the everyday deploy key");
        }
        // Once the plan records the namespace's caller, only that key may
        // deploy plan rows there: another key would put them at other
        // addresses than every other network of the namespace.
        string memory ns = namespace();
        if (!_eq(ns, "local")) {
            string memory recorded = VM.parseJsonString(_plan(), string.concat(".namespaces.", ns, ".caller"));
            if (bytes(recorded).length != 0) {
                require(
                    s.addr == VM.parseAddress(recorded),
                    string.concat("AddressPlan: PLAN_CALLER is not the plan caller the plan records for ", ns)
                );
            }
        }
    }

    /// @notice Deploy the plan row `label`: `artifact`'s creation code with
    ///         `constructorArgs`, through the factory, broadcast as `planCaller`.
    ///         Called while `resume` is broadcasting; the broadcast is handed
    ///         to `planCaller` for this deploy and back to `resume` after.
    /// @param  artifact `type(C).name` of the contract (see ArtifactDeploy:
    ///         never a literal).
    function deployPlanned(
        string memory label,
        string memory artifact,
        bytes memory constructorArgs,
        Signer memory planCaller,
        Signer memory resume
    ) internal returns (address deployed) {
        VM.stopBroadcast();
        deployed = deployPlannedNow(label, artifact, constructorArgs, planCaller);
        Signers.start(resume);
    }

    /// @notice {deployPlanned} with no broadcast running before or after.
    function deployPlannedNow(
        string memory label,
        string memory artifact,
        bytes memory constructorArgs,
        Signer memory planCaller
    ) internal returns (address deployed) {
        address factory = ensureFactory(planCaller);
        string memory ns = namespace();
        bytes32 s = salt(ns, label);
        if (_eq(ns, "local")) s = keccak256(abi.encode(s, VM.getNonce(planCaller.addr)));
        address predicted = AddressPlanFactory(factory).predict(planCaller.addr, s);
        require(predicted.code.length == 0, string.concat("AddressPlan: the planned address of ", label, " already holds code - bump its version on every network of the namespace"));
        bytes memory code = abi.encodePacked(VM.getCode(artifact), constructorArgs);
        Signers.broadcastNext(planCaller);
        deployed = AddressPlanFactory(factory).deploy(s, code);
        require(deployed == predicted, string.concat("AddressPlan: ", label, " did not land at its planned address"));
    }

    /// @notice The factory, deployed through the keyless deployer when this
    ///         network has none yet (broadcast as `sender`). Refuses a factory
    ///         address other than the plan's record, so a changed factory
    ///         build cannot move every planned address unnoticed.
    function ensureFactory(Signer memory sender) internal returns (address factory) {
        factory = factoryAddress();
        if (!_eq(namespace(), "local")) {
            require(
                factory == VM.parseJsonAddress(_plan(), ".factory"),
                "AddressPlan: this build's AddressPlanFactory is not the plan's - its address would move every planned contract"
            );
        }
        if (factory.code.length != 0) return factory;
        if (KEYLESS_DEPLOYER.code.length == 0) {
            require(
                block.chainid == 31337 || VM.isContext(VmSafe.ForgeContext.TestGroup),
                "AddressPlan: this network has no keyless CREATE2 deployer"
            );
            VM.etch(KEYLESS_DEPLOYER, KEYLESS_DEPLOYER_CODE);
        }
        bytes memory input = abi.encodePacked(FACTORY_SALT, VM.getCode(type(AddressPlanFactory).name));
        Signers.broadcastNext(sender);
        (bool ok,) = KEYLESS_DEPLOYER.call(input);
        require(ok && factory.code.length != 0, "AddressPlan: the keyless deployer did not create the factory");
    }

    /// @dev The plan's version key for a namespace (`local` uses testnet's).
    function _versionNamespace(string memory ns) private pure returns (string memory) {
        return _eq(ns, "local") ? "testnet" : ns;
    }

    /// @dev The JSON path of the row labelled `label`.
    function _rowPath(string memory label) private view returns (string memory) {
        string memory json = _plan();
        for (uint256 i;; ++i) {
            string memory row = string.concat(".contracts[", VM.toString(i), "]");
            require(VM.keyExistsJson(json, row), string.concat("AddressPlan: no plan row for ", label));
            if (_eq(VM.parseJsonString(json, string.concat(row, ".label")), label)) return row;
        }
    }

    function _plan() private view returns (string memory) {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        return VM.readFile(string.concat(VM.projectRoot(), "/", PLAN_PATH));
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
