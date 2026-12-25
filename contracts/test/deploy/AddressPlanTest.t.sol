// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {AddressPlanFactory} from "../../src/deploy/AddressPlanFactory.sol";
import {VPFIMirrorToken} from "../../src/crosschain/VPFIMirrorToken.sol";
import {AddressPlan} from "../../script/lib/AddressPlan.sol";
import {LaunchAddressPlan} from "../../script/lib/LaunchAddressPlan.sol";
import {ArtifactDeploy} from "../../script/lib/ArtifactDeploy.sol";
import {Signer, Signers} from "../../script/lib/Signers.sol";

/// @dev A contract that only records who constructed it.
contract SenderProbe {
    address public immutable constructedBy;

    constructor() {
        constructedBy = msg.sender;
    }
}

/// @dev Answers the two immutables the launch check reads.
contract SatelliteProbe {
    address public immutable diamond;
    bytes32 public immutable PROXY_INIT_CODE_HASH;

    constructor(address diamond_, bytes32 hash_) {
        diamond = diamond_;
        PROXY_INIT_CODE_HASH = hash_;
    }
}

/**
 * @title  AddressPlanTest — the same-address plan (#4365)
 * @notice The factory's rules (the address depends on the caller and the salt
 *         only; a salt is used once), the plan file (its factory record, its
 *         namespaces) and the launch check's refusal of a planted address or
 *         code mismatch. The two-network deploy of the Diamond, the position
 *         token contract and the vault beacon, and a user's vault address on
 *         both, are in `DeployDiamondIntegrationTest`.
 */
contract AddressPlanTest is Test {
    uint256 internal constant PLAN_KEY = 0x9a11;
    uint256 internal constant OTHER_KEY = 0x9a12;

    AddressPlanFactory internal factory;

    function setUp() public {
        factory = AddressPlanFactory(ArtifactDeploy.deploy(type(AddressPlanFactory).name));
    }

    // ─── The factory ──────────────────────────────────────────────────

    /// The address depends on the caller: the same salt gives another
    /// caller another address, and each lands where predicted and is
    /// stated by `PlannedDeploy`.
    function test_OtherCallerOtherAddress() public {
        bytes32 salt = keccak256("row");
        address a = makeAddr("caller-a");
        address b = makeAddr("caller-b");
        assertTrue(factory.predict(a, salt) != factory.predict(b, salt), "two callers share an address");

        bytes memory code = type(SenderProbe).creationCode;
        vm.expectEmit(true, true, false, true, address(factory));
        emit AddressPlanFactory.PlannedDeploy(b, salt, factory.predict(b, salt));
        vm.prank(b);
        address byB = factory.deploy(salt, code);
        assertEq(byB, factory.predict(b, salt), "b's deploy is not at b's address");
        assertEq(factory.predict(a, salt).code.length, 0, "b's deploy took a's address");
        vm.prank(a);
        assertEq(factory.deploy(salt, code), factory.predict(a, salt), "a's deploy is not at a's address");
    }

    /// The address ignores the code and its arguments: different creation
    /// code at the same caller and salt predicts one address.
    function test_AddressIgnoresTheCode() public {
        bytes32 salt = keccak256("row");
        address a = makeAddr("caller-a");
        address predicted = factory.predict(a, salt);
        uint256 snap = vm.snapshotState();
        vm.prank(a);
        assertEq(factory.deploy(salt, type(SenderProbe).creationCode), predicted);
        vm.revertToState(snap);
        vm.prank(a);
        assertEq(factory.deploy(salt, abi.encodePacked(type(SenderProbe).creationCode, uint256(1))), predicted);
    }

    /// A salt is used once per caller.
    function test_SaltUsedOnce() public {
        bytes32 salt = keccak256("row");
        address a = makeAddr("caller-a");
        vm.startPrank(a);
        factory.deploy(salt, type(SenderProbe).creationCode);
        vm.expectRevert(abi.encodeWithSelector(AddressPlanFactory.PlannedAddressTaken.selector, a, salt));
        factory.deploy(salt, type(SenderProbe).creationCode);
        vm.stopPrank();
    }

    /// A planned contract's constructor sees the factory's one-use proxy, not
    /// the caller: the reason no planned constructor may read msg.sender.
    function test_ConstructorSeesTheProxyNotTheCaller() public {
        address a = makeAddr("caller-a");
        vm.prank(a);
        address probe = factory.deploy(keccak256("row"), type(SenderProbe).creationCode);
        address seen = SenderProbe(probe).constructedBy();
        assertTrue(seen != a && seen != address(factory), "the constructor saw the caller or the factory");
    }

    /// A creation that reverts is refused and leaves the salt free.
    function test_FailedCreationRefused() public {
        address a = makeAddr("caller-a");
        bytes32 salt = keccak256("row");
        vm.prank(a);
        vm.expectRevert(abi.encodeWithSelector(AddressPlanFactory.PlannedDeployFailed.selector, a, salt));
        factory.deploy(salt, hex"fe");
    }

    // ─── The plan file ────────────────────────────────────────────────

    /// The plan records this build's factory address, so a changed factory
    /// build (which would move every planned contract) is a red test here.
    function test_PlanRecordsThisBuildsFactory() public view {
        string memory plan = vm.readFile(string.concat(vm.projectRoot(), "/", AddressPlan.PLAN_PATH));
        assertEq(
            AddressPlan.factoryAddress(),
            vm.parseJsonAddress(plan, ".factory"),
            "deployments/address-plan.json .factory is not the committed factory code's address"
        );
        assertEq(
            _withoutMetadata(AddressPlan.FACTORY_CREATION_CODE),
            _withoutMetadata(vm.getCode(type(AddressPlanFactory).name)),
            "AddressPlan.FACTORY_CREATION_CODE is not this build's AddressPlanFactory (metadata aside)"
        );
    }

    /// `code` without the compiler's CBOR metadata tail (its length is the
    /// last two bytes).
    function _withoutMetadata(bytes memory code) internal pure returns (bytes memory out) {
        uint256 tail = (uint256(uint8(code[code.length - 2])) << 8 | uint8(code[code.length - 1])) + 2;
        out = new bytes(code.length - tail);
        for (uint256 i; i < out.length; ++i) out[i] = code[i];
    }

    /// The plan names every must-match contract the deploy scripts create,
    /// and each is a must-match row.
    function test_PlanNamesEveryMustMatchContract() public view {
        string memory plan = vm.readFile(string.concat(vm.projectRoot(), "/", AddressPlan.PLAN_PATH));
        string[6] memory labels =
            ["VaipakamDiamond", "PositionNFT", "VaultBeacon", "VPFIToken", "CcipMessenger", "VaipakamTimelock"];
        uint256 rows;
        while (vm.keyExistsJson(plan, string.concat(".contracts[", vm.toString(rows), "]"))) ++rows;
        assertEq(rows, labels.length, "the plan lists other contracts than the deploy's must-match set");
        for (uint256 i; i < labels.length; ++i) {
            bool found;
            for (uint256 r; r < rows; ++r) {
                string memory row = string.concat(".contracts[", vm.toString(r), "]");
                if (keccak256(bytes(vm.parseJsonString(plan, string.concat(row, ".label")))) != keccak256(bytes(labels[i]))) continue;
                assertTrue(vm.parseJsonBool(plan, string.concat(row, ".mustMatch")), labels[i]);
                // The launch check builds only the artifacts it imports, so
                // every row's artifact must be one of them.
                assertTrue(
                    LaunchAddressPlan.isPlannedArtifact(vm.parseJsonString(plan, string.concat(row, ".artifact"))),
                    string.concat(labels[i], "'s artifact is not imported by LaunchAddressPlan")
                );
                found = true;
            }
            assertTrue(found, string.concat("no plan row for ", labels[i]));
        }
    }

    /// Testnet addresses never equal mainnet ones.
    function test_TestnetDiffersFromMainnet() public view {
        string[6] memory labels =
            ["VaipakamDiamond", "PositionNFT", "VaultBeacon", "VPFIToken", "CcipMessenger", "VaipakamTimelock"];
        address caller = vm.addr(PLAN_KEY);
        for (uint256 i; i < labels.length; ++i) {
            assertTrue(
                AddressPlan.predictOffline(caller, AddressPlan.salt("mainnet", labels[i]))
                    != AddressPlan.predictOffline(caller, AddressPlan.salt("testnet", labels[i])),
                labels[i]
            );
        }
    }

    /// The namespace follows the plan's mainnet list.
    function test_Namespaces() public {
        vm.chainId(8453);
        assertEq(AddressPlan.namespace(), "mainnet");
        vm.chainId(56);
        assertEq(AddressPlan.namespace(), "mainnet");
        vm.chainId(84532);
        assertEq(AddressPlan.namespace(), "testnet");
        vm.chainId(31337);
        assertEq(AddressPlan.namespace(), "local");
    }

    /// Once the plan records a caller, every other key is refused; before
    /// that, nobody is.
    function test_OnlyTheRecordedCallerDeploys() public {
        address recorded = vm.addr(PLAN_KEY);
        this.requireRecorded(vm.toString(recorded), recorded);
        this.requireRecorded("", vm.addr(OTHER_KEY));
        vm.expectRevert(bytes("AddressPlan: PLAN_CALLER is not the plan caller the plan records for testnet"));
        this.requireRecorded(vm.toString(recorded), vm.addr(OTHER_KEY));
    }

    /// Real chains and rehearsals are bound; tests and browser-test nodes,
    /// which sign with throwaway keys, are not.
    function test_RecordedCallerBindsRealRunsAndRehearsals() public pure {
        assertTrue(AddressPlan.recordedCallerBinds(false, false, false), "a real chain is not bound");
        assertTrue(AddressPlan.recordedCallerBinds(false, true, true), "a rehearsal is not bound");
        assertFalse(AddressPlan.recordedCallerBinds(false, true, false), "a browser-test node is bound");
        assertFalse(AddressPlan.recordedCallerBinds(true, false, false), "a test is bound");
    }

    /// The external call `expectRevert` needs around the library's check.
    function requireRecorded(string calldata recorded, address signer) external pure {
        AddressPlan.requireRecordedCaller(recorded, signer, "testnet");
    }

    // ─── The launch check ─────────────────────────────────────────────

    /// A planned token proxy on a mirror testnet passes; a record naming
    /// another address, or other code at the planned address, differs.
    function test_LaunchCheckRefusesPlantedMismatches() public {
        vm.chainId(421614);
        Signer memory planCaller = Signers.fromKey("PLAN_CALLER", PLAN_KEY);
        address impl = ArtifactDeploy.deploy(type(VPFIMirrorToken).name);
        address token = AddressPlan.deployPlannedNow(
            "VPFIToken",
            type(ERC1967Proxy).name,
            abi.encode(impl, abi.encodeCall(VPFIMirrorToken.initialize, (makeAddr("admin")))),
            planCaller
        );
        assertEq(token, AddressPlan.predictOffline(planCaller.addr, AddressPlan.salt("testnet", "VPFIToken")));

        assertEq(_status(token, planCaller.addr), "ok", "the planned token does not pass");
        assertEq(_status(makeAddr("elsewhere"), planCaller.addr), "differs", "a recorded address off the plan passes");
        assertEq(_status(token, vm.addr(OTHER_KEY)), "differs", "another plan caller's prediction passes");

        vm.etch(token, hex"6000");
        assertEq(_status(token, planCaller.addr), "differs", "code that is not this build's passes");
    }

    /// The compiler's metadata hash names the folder a tree was built in, so
    /// the same source built elsewhere passes; any other byte that differs,
    /// the marker around the hash included, does not.
    function test_LaunchCheckIgnoresOnlyTheMetadataHash() public pure {
        // Code, a nested contract's metadata, code, the contract's own metadata.
        bytes memory meta1 = abi.encodePacked(hex"a2646970667358221220", bytes32(uint256(1)), hex"64736f6c634300081d0033");
        bytes memory meta2 = abi.encodePacked(hex"a2646970667358221220", bytes32(uint256(2)), hex"64736f6c634300081d0033");
        bytes memory built = abi.encodePacked(hex"6001600201", meta1, hex"600300", meta1);
        assertTrue(LaunchAddressPlan.sameButMetadataHash(built, abi.encodePacked(hex"6001600201", meta2, hex"600300", meta2)));

        uint256 ignored;
        for (uint256 i; i < built.length; ++i) {
            bytes memory live = bytes.concat(built);
            live[i] ^= 0x01;
            if (LaunchAddressPlan.sameButMetadataHash(built, live)) ++ignored;
        }
        assertEq(ignored, 64, "only the two hashes may differ");

        // A hash the live code claims where this build has none counts as code.
        bytes memory plain = abi.encodePacked(hex"a2646970667358221220", bytes32(uint256(1)), hex"64736f6c634400081d0033");
        bytes memory other = abi.encodePacked(hex"a2646970667358221220", bytes32(uint256(2)), hex"64736f6c634400081d0033");
        assertFalse(LaunchAddressPlan.sameButMetadataHash(plain, other));
        assertFalse(LaunchAddressPlan.sameButMetadataHash(built, bytes.concat(built, hex"00")));
    }

    /// The vault proxy's code hash and the satellites' Diamond are immutables,
    /// which the code comparison leaves out: each is read on its own.
    function test_LaunchCheckReadsWhatTheCodeComparisonLeavesOut() public {
        bytes32 planned = vm.parseJsonBytes32(_plan(), ".namespaces.testnet.vaultProxyInitCodeHash");
        address diamond = makeAddr("diamond");
        SatelliteProbe nft = new SatelliteProbe(diamond, bytes32(0));
        string memory good = _satellites(diamond, address(nft), address(new SatelliteProbe(diamond, planned)));
        assertEq(_testnetRow(good, "VaultProxyCode"), "ok");
        assertEq(_testnetRow(good, "SatelliteDiamond"), "ok");

        string memory otherCode =
            _satellites(diamond, address(nft), address(new SatelliteProbe(diamond, keccak256("another folder"))));
        assertEq(_testnetRow(otherCode, "VaultProxyCode"), "differs", "another vault proxy code passes");
        address stranger = address(new SatelliteProbe(makeAddr("other"), planned));
        assertEq(_testnetRow(_satellites(diamond, address(nft), stranger), "SatelliteDiamond"), "differs", "a beacon of another Diamond passes");
        assertEq(_testnetRow(_satellites(diamond, stranger, address(nft)), "SatelliteDiamond"), "differs", "a token of another Diamond passes");

        // Nothing to read, or nothing recorded, is unknown.
        assertEq(_testnetRow("{}", "VaultProxyCode"), "unknown");
        assertEq(_testnetRow("{}", "SatelliteDiamond"), "unknown");
        LaunchAddressPlan.Finding[] memory f = LaunchAddressPlan.checkAgainst(_plan(), good, "", "mainnet", "");
        assertEq(_find(f, "VaultProxyCode"), "unknown", "an unrecorded hash passes");
    }

    function _satellites(address diamond, address nft, address beacon) internal pure returns (string memory) {
        return string.concat(
            '{"diamond":"', vm.toString(diamond), '","positionNFT":"', vm.toString(nft), '","vaultBeacon":"', vm.toString(beacon), '"}'
        );
    }

    function _testnetRow(string memory json, string memory label) internal view returns (string memory) {
        return _find(LaunchAddressPlan.checkAgainst(_plan(), json, "", "testnet", ""), label);
    }

    /// A plan caller not recorded yet is unknown, never a pass.
    function test_LaunchCheckUnknownWithoutCaller() public {
        vm.chainId(421614);
        string memory json = string.concat('{"vpfiMirror":"', vm.toString(makeAddr("token")), '"}');
        LaunchAddressPlan.Finding[] memory f = LaunchAddressPlan.checkAgainst(_plan(), json, "", "testnet", "");
        assertEq(LaunchAddressPlan.status(f), "unknown");
    }

    /// A network that declares the token row not installed may lack the
    /// token and the messenger; one that records them is still checked.
    function test_LaunchCheckHonoursNotInstalled() public {
        vm.chainId(10);
        string memory caller = vm.toString(vm.addr(PLAN_KEY));
        string memory json = '{"notInstalled":["platform-token-and-transport"]}';
        LaunchAddressPlan.Finding[] memory f = LaunchAddressPlan.checkAgainst(_plan(), json, "", "mainnet", caller);
        assertEq(_find(f, "VPFIToken"), "ok", "a declared absent token differs");
        assertEq(_find(f, "CcipMessenger"), "ok", "a declared absent messenger differs");
        assertEq(_find(f, "VaipakamDiamond"), "differs", "an absent Diamond passes");

        json = string.concat('{"notInstalled":["platform-token-and-transport"],"vpfiMirror":"', vm.toString(makeAddr("x")), '"}');
        f = LaunchAddressPlan.checkAgainst(_plan(), json, "", "mainnet", caller);
        assertEq(_find(f, "VPFIToken"), "differs", "a recorded token off the plan passes under the declaration");

        f = LaunchAddressPlan.checkAgainst(_plan(), "{}", "", "mainnet", caller);
        assertEq(_find(f, "VPFIToken"), "differs", "an absent token passes without the declaration");
    }

    /// The governance Safe row reads the network's Safe from the handover
    /// record, never the bootstrap admin in addresses.json.
    function test_LaunchCheckGovernanceSafeFromHandover() public {
        string memory safe = vm.toString(makeAddr("safe"));
        string memory plan = _withSafe(safe);
        string memory admin = string.concat('{"admin":"', vm.toString(makeAddr("admin")), '"}');
        LaunchAddressPlan.Finding[] memory f = LaunchAddressPlan.checkAgainst(plan, admin, "", "mainnet", "");
        assertEq(_find(f, "GovernanceSafe"), "unknown", "no handover record reads as known");
        string memory record = string.concat('{"EMERGENCY_REVOKER_ADDRESS":"', safe, '"}');
        f = LaunchAddressPlan.checkAgainst(plan, admin, record, "mainnet", "");
        assertEq(_find(f, "GovernanceSafe"), "ok", "the recorded Safe does not pass");
        record = string.concat('{"EMERGENCY_REVOKER_ADDRESS":"', vm.toString(makeAddr("other")), '"}');
        f = LaunchAddressPlan.checkAgainst(plan, admin, record, "mainnet", "");
        assertEq(_find(f, "GovernanceSafe"), "differs", "another Safe passes");
        // A testnet keeps its own Safe and is never held to the mainnet one,
        // with or without a handover record.
        f = LaunchAddressPlan.checkAgainst(plan, admin, record, "testnet", "");
        assertEq(_find(f, "GovernanceSafe"), "ok", "a testnet is held to the mainnet Safe");
        f = LaunchAddressPlan.checkAgainst(plan, admin, "", "testnet", "");
        assertEq(_find(f, "GovernanceSafe"), "ok", "a testnet without a handover record is not ok");
    }

    /// The committed plan with the governance Safe's address filled in.
    function _withSafe(string memory safe) internal view returns (string memory) {
        string memory p = _plan();
        bytes memory from = bytes('"handoverKey": "EMERGENCY_REVOKER_ADDRESS", "address": ""');
        bytes memory b = bytes(p);
        for (uint256 i; i + from.length <= b.length; ++i) {
            bool hit = true;
            for (uint256 j; j < from.length && hit; ++j) if (b[i + j] != from[j]) hit = false;
            if (!hit) continue;
            bytes memory head = new bytes(i);
            for (uint256 j; j < i; ++j) head[j] = b[j];
            bytes memory tail = new bytes(b.length - i - from.length);
            for (uint256 j; j < tail.length; ++j) tail[j] = b[i + from.length + j];
            return string.concat(string(head), '"handoverKey": "EMERGENCY_REVOKER_ADDRESS", "address": "', safe, '"', string(tail));
        }
        revert("plan has no governance Safe row");
    }

    function _find(LaunchAddressPlan.Finding[] memory f, string memory label) internal pure returns (string memory) {
        for (uint256 i; i < f.length; ++i) {
            if (keccak256(bytes(f[i].label)) == keccak256(bytes(label))) return f[i].status;
        }
        revert(string.concat("no finding for ", label));
    }

    function _status(address recorded, address caller) internal view returns (string memory) {
        string memory json = string.concat('{"vpfiMirror":"', vm.toString(recorded), '"}');
        LaunchAddressPlan.Finding[] memory f =
            LaunchAddressPlan.checkAgainst(_plan(), json, "", "testnet", vm.toString(caller));
        for (uint256 i; i < f.length; ++i) {
            if (keccak256(bytes(f[i].label)) == keccak256("VPFIToken")) return f[i].status;
        }
        revert("no VPFIToken finding");
    }

    function _plan() internal view returns (string memory) {
        return vm.readFile(string.concat(vm.projectRoot(), "/", AddressPlan.PLAN_PATH));
    }
}
