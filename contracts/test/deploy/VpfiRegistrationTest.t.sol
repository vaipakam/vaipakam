// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VpfiRegistration} from "../../script/lib/VpfiRegistration.sol";
import {ArtifactRootBase, ARTIFACT_SCRATCH_PREFIX} from "../../script/lib/ArtifactRoot.sol";

/// @dev Stands in for the Diamond's token facet.
contract VpfiFacetStub {
    address public getVPFIToken;
    bool public isCanonicalVpfiChain;

    function setVPFIToken(address t) external {
        getVPFIToken = t;
    }

    function setCanonicalVPFIChain(bool c) external {
        isCanonicalVpfiChain = c;
    }
}

contract VpfiRegistrationHarness is ArtifactRootBase {
    function configure(address diamond) external returns (address token, bool canonical) {
        (token, canonical) = VpfiRegistration.resolve();
        VpfiRegistration.requireToken(token, canonical);
        VpfiRegistration.register(diamond, token, canonical);
    }

    function verify(address diamond, address token, bool canonical) external view {
        VpfiRegistration.verify(diamond, token, canonical);
    }
}

/// @title  VpfiRegistrationTest
/// @notice Every script that registers the VPFI token gives the chain its role
///         too, and reads both back.
contract VpfiRegistrationTest is Test {
    address internal constant TOKEN = address(0x70C3);
    VpfiRegistrationHarness internal h;
    VpfiFacetStub internal d;

    function _on(uint256 chainId, string memory slug, string memory key, string memory test) internal {
        h = new VpfiRegistrationHarness();
        d = new VpfiFacetStub();
        string memory root = string.concat(ARTIFACT_SCRATCH_PREFIX, "vpfi-registration/", test);
        h.setArtifactRootOverride(root);
        vm.createDir(string.concat(root, "/", slug), true);
        vm.writeFile(
            string.concat(root, "/", slug, "/addresses.json"),
            string.concat('{"', key, '":"', vm.toString(TOKEN), '"}')
        );
        vm.chainId(chainId);
    }

    function test_BaseSepoliaIsMarkedCanonical() public {
        _on(84532, "base-sepolia", "vpfiToken", "canonical");
        (address token, bool canonical) = h.configure(address(d));
        assertEq(token, TOKEN);
        assertTrue(canonical);
        assertEq(d.getVPFIToken(), TOKEN);
        assertTrue(d.isCanonicalVpfiChain());
    }

    function test_AMirrorIsNotMarked() public {
        _on(421614, "arb-sepolia", "vpfiMirror", "mirror");
        (address token, bool canonical) = h.configure(address(d));
        assertEq(token, TOKEN);
        assertFalse(canonical);
        assertEq(d.getVPFIToken(), TOKEN);
        assertFalse(d.isCanonicalVpfiChain());
    }

    function test_AMirrorDiamondMarkedCanonicalIsRefused() public {
        _on(421614, "arb-sepolia", "vpfiMirror", "mirror-marked");
        d.setCanonicalVPFIChain(true);
        vm.expectRevert(
            bytes(
                "VpfiRegistration: a mirror chain's Diamond is marked canonical -- it could mint VPFI; clear the mark first"
            )
        );
        h.configure(address(d));
    }

    function test_ALocalChainIsCanonicalWhenItsRecordHasTheToken() public {
        _on(31337, "anvil", "vpfiToken", "local-canonical");
        (, bool canonical) = h.configure(address(d));
        assertTrue(canonical);
        _on(31337, "anvil", "vpfiMirror", "local-mirror");
        (, canonical) = h.configure(address(d));
        assertFalse(canonical);
    }

    function test_AChainWithNoTokenRecordedIsRefused() public {
        _on(421614, "arb-sepolia", "other", "none");
        vm.expectRevert(bytes("VpfiRegistration: .vpfiMirror not deployed (run DeployCrosschain first)"));
        h.configure(address(d));
    }

    function test_TheReadBackRefusesAnotherToken() public {
        _on(84532, "base-sepolia", "vpfiToken", "other-token");
        h.configure(address(d));
        vm.expectRevert(bytes("VpfiRegistration: the Diamond does not name this chain's VPFI token"));
        h.verify(address(d), address(0xBAD), true);
        d.setCanonicalVPFIChain(false);
        vm.expectRevert(bytes("VpfiRegistration: the canonical chain's Diamond is not marked canonical"));
        h.verify(address(d), TOKEN, true);
    }
}
