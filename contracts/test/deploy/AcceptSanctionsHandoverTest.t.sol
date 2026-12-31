// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {AcceptSanctionsHandover} from "../../script/AcceptSanctionsHandover.s.sol";
import {Deployments} from "../../script/lib/Deployments.sol";
import {ARTIFACT_SCRATCH_PREFIX} from "../../script/lib/ArtifactRoot.sol";
import {SanctionsList} from "../../src/compliance/SanctionsList.sol";

/// @title  AcceptSanctionsHandoverTest
/// @notice The admin takes over the carried sanctions contracts only where a
///         transfer to it is pending, does nothing where it already owns them,
///         and refuses every other state before anything is sent.
contract AcceptSanctionsHandoverTest is Test {
    uint256 internal adminKey = 0xA11CE;
    address internal admin;
    address internal old = makeAddr("the admin before");
    string internal root;
    AcceptSanctionsHandover internal s;
    // Two `Ownable2Step` contracts; what else they do plays no part here.
    SanctionsList internal list;
    SanctionsList internal standIn;

    function setUp() public {
        admin = vm.addr(adminKey);
        vm.setEnv("ADMIN_PRIVATE_KEY", vm.toString(adminKey));
        vm.setEnv("ADMIN_ADDRESS", vm.toString(admin));
        vm.chainId(84532);
        list = new SanctionsList(old, address(0));
        standIn = new SanctionsList(old, address(0));
    }

    function _script(string memory name, bool withList, bool withStandIn) internal {
        s = new AcceptSanctionsHandover();
        root = string.concat(ARTIFACT_SCRATCH_PREFIX, "accept-sanctions-handover-", name);
        s.setArtifactRootOverride(root);
        string memory dir = string.concat(root, "/", Deployments.chainSlug());
        vm.createDir(dir, true);
        string memory path = string.concat(dir, "/addresses.json");
        vm.writeJson("{\"chainId\":84532}", path);
        if (withList) vm.writeJson(vm.toString(address(list)), path, ".sanctionsList");
        if (withStandIn) vm.writeJson(vm.toString(address(standIn)), path, ".sanctionsOracleStandIn");
    }

    function _give(SanctionsList c, address to) internal {
        vm.prank(old);
        c.transferOwnership(to);
    }

    function _refuses(string memory what) internal {
        vm.expectRevert(
            bytes(
                string.concat(
                    "AcceptSanctionsHandover: the recorded ",
                    what,
                    " is neither the admin's nor being transferred to the admin - its owner starts the transfer to this admin first. Nothing was sent"
                )
            )
        );
        s.runWith();
    }

    function test_AcceptsWhatIsPendingAndASecondRunSendsNothing() public {
        _script("both", true, true);
        _give(list, admin);
        _give(standIn, admin);
        s.runWith();
        assertEq(list.owner(), admin);
        assertEq(standIn.owner(), admin);
        assertEq(list.pendingOwner(), address(0));
        assertEq(standIn.pendingOwner(), address(0));
        uint64 sent = vm.getNonce(admin);
        s.runWith();
        assertEq(vm.getNonce(admin), sent, "nothing left to send");
        vm.removeDir(root, true);
    }

    function test_AStoppedRunIsCompleted() public {
        _script("half", true, true);
        _give(list, admin);
        _give(standIn, admin);
        vm.prank(admin);
        list.acceptOwnership();
        s.runWith();
        assertEq(standIn.owner(), admin);
        vm.removeDir(root, true);
    }

    function test_OnlyWhatTheChainRecords() public {
        _script("none", false, false);
        _give(list, admin);
        s.runWith();
        assertEq(list.owner(), old, "not recorded, not touched");
        vm.removeDir(root, true);
    }

    function test_RefusesEveryOtherStateBeforeSending() public {
        _script("refused", true, true);
        _refuses("SanctionsList"); // no transfer started
        _give(list, makeAddr("somebody else"));
        _refuses("SanctionsList");

        // The list is ready, the stand-in is not: the list stays as it was.
        _give(list, admin);
        _refuses("sanctions oracle stand-in");
        assertEq(list.owner(), old, "nothing was sent");

        // Owned by the admin, who is giving it away: not the admin's alone.
        _give(standIn, admin);
        s.runWith();
        vm.prank(admin);
        list.transferOwnership(makeAddr("somebody else"));
        _refuses("SanctionsList");
        vm.removeDir(root, true);
    }

    function test_AnAddressThatAnswersNeitherQuestionIsRefused() public {
        _script("no-code", true, false);
        vm.etch(address(list), "");
        _refuses("SanctionsList");
        vm.removeDir(root, true);
    }

    function test_RefusesAMainNetwork() public {
        _script("mainnet", true, false);
        vm.chainId(8453);
        vm.expectRevert(bytes("AcceptSanctionsHandover: for a test network only"));
        s.runWith();
        vm.removeDir(root, true);
    }
}
