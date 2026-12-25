// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm, VmSafe} from "forge-std/Vm.sol";
import {AddressPlanFactory} from "../../src/deploy/AddressPlanFactory.sol";
import {Signer, Signers} from "./Signers.sol";
import {Deployments} from "./Deployments.sol";
import {carriesLocalNodeMarker, rehearsalMode} from "./ArtifactRoot.sol";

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

    /// @dev The factory's creation code, committed rather than read from the
    ///      build: the compiler's metadata tail differs from one build
    ///      environment to another, and with it the keyless deployer's
    ///      address for the factory, which would move every planned
    ///      contract. AddressPlanTest holds this code's executable part
    ///      equal to this build's AddressPlanFactory (metadata aside); a
    ///      change to the factory source must replace this constant AND the
    ///      plan's recorded factory address in one commit.
    bytes internal constant FACTORY_CREATION_CODE =
        hex"60808060405234601557610348908161001a8239f35b5f80fdfe60806040526004361015610011575f80fd5b5f3560e01c806364fb6f5e146101a45763cdcb760a1461002f575f80fd5b60403660031901126101a05760043560243567ffffffffffffffff81116101a057366023820112156101a05780600401359067ffffffffffffffff82116101a05736602483830101116101a057610086833361028e565b61008e610260565b6020815191015ff5906001600160a01b03821615610189578160245f93926100b685946102be565b95806040519384930183378101848152039134905af13d15610184573d67ffffffffffffffff811161017057604051906100fa601f8201601f19166020018361023e565b81525f60203d92013e5b158015610167575b610150576020916040519160018060a01b0316918281527fb93bb347be352b20196625ca09b7911d3a76ac17cce911abd7dc2c0db2f13c2b843392a3604051908152f35b50633f8cc35f60e11b5f523360045260245260445ffd5b50803b1561010c565b634e487b7160e01b5f52604160045260245ffd5b610104565b83630ad7c65b60e31b5f523360045260245260445ffd5b5f80fd5b346101a05760403660031901126101a0576004356001600160a01b03811681036101a05761022c6101da6020926024359061028e565b6101e2610260565b83815191012090604051918483019160ff60f81b83523060601b6021850152603584015260558301526055825261021a60758361023e565b905190206001600160a01b03166102be565b6040516001600160a01b039091168152f35b90601f8019910116810190811067ffffffffffffffff82111761017057604052565b6040519061026f60408361023e565b601082526f67363d3d37363d34f03d5260086018f360801b6020830152565b604080516001600160a01b03909216602083019081528282019390935281526102b860608261023e565b51902090565b6040516135a560f21b6020820190815260609290921b6bffffffffffffffffffffffff19166022820152600160f81b6036820152601781529061030260378361023e565b905190206001600160a01b03169056fea2646970667358221220e2d173d18aeb56d731f09629c92210f47bc98694b6757b9a28b4cc2c7450c45b64736f6c634300081d0033";

    /// @notice Where the factory sits on every network: the keyless
    ///         deployer's CREATE2 address for the committed factory code.
    function factoryAddress() internal pure returns (address) {
        bytes32 codeHash = keccak256(FACTORY_CREATION_CODE);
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
        bool test = VM.isContext(VmSafe.ForgeContext.TestGroup);
        bool production = Deployments.requiresProductionGovernance() && !test;
        if (s.addr == address(0)) {
            require(!production, "AddressPlan: a production chain needs PLAN_CALLER (the cold plan key) for the same-address deploys");
            s = deployer;
        } else if (production) {
            require(s.addr != deployer.addr, "AddressPlan: PLAN_CALLER must not be the everyday deploy key");
        }
        string memory ns = namespace();
        if (!_eq(ns, "local") && recordedCallerBinds(test, carriesLocalNodeMarker(), !test && rehearsalMode())) {
            requireRecordedCaller(VM.parseJsonString(_plan(), string.concat(".namespaces.", ns, ".caller")), s.addr, ns);
        }
    }

    /// @notice Whether the plan's recorded caller binds this run. It binds
    ///         every run against a real chain, and a rehearsal, which must
    ///         show what the real deploy would do. It does not bind a test,
    ///         or a browser-test node that presents a real chain's id: both
    ///         sign with throwaway keys and their addresses are never
    ///         launch-checked. A real chain can't carry the local-node marker
    ///         (`ArtifactRoot.sol`), so no real run can pass for one.
    function recordedCallerBinds(bool test, bool marker, bool rehearsal) internal pure returns (bool) {
        return !test && (rehearsal || !marker);
    }

    /// @notice Refuses `signer` when the plan records another caller for `ns`.
    ///         Once the plan records the namespace's caller, only that key may
    ///         deploy plan rows there: another key would put them at other
    ///         addresses than every other network of the namespace. An empty
    ///         `recorded` (no caller recorded yet) refuses nobody.
    function requireRecordedCaller(string memory recorded, address signer, string memory ns) internal pure {
        if (bytes(recorded).length == 0) return;
        require(
            signer == VM.parseAddress(recorded),
            string.concat("AddressPlan: PLAN_CALLER is not the plan caller the plan records for ", ns)
        );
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
    ///         code cannot move every planned address unnoticed.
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
        bytes memory input = abi.encodePacked(FACTORY_SALT, FACTORY_CREATION_CODE);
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
