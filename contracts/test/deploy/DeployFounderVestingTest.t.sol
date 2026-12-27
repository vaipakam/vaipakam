// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {DeployFounderVesting} from "../../script/DeployFounderVesting.s.sol";
import {ArtifactRootBase, ARTIFACT_SCRATCH_PREFIX} from "../../script/lib/ArtifactRoot.sol";
import {Signers} from "../../script/lib/Signers.sol";
import {VaipakamVestingWallet} from "../../src/token/VaipakamVestingWallet.sol";
import {ERC20Mock} from "../mocks/ERC20Mock.sol";

/// @dev Stands in for the Diamond: names the token and mints it.
contract MintingDiamondStub {
    ERC20Mock public immutable token = new ERC20Mock("VPFI", "VPFI", 18);

    function getVPFIToken() external view returns (address) {
        return address(token);
    }

    function mintVPFI(address to, uint256 amount) external {
        token.mint(to, amount);
    }
}

/// @dev The script under a redirected artifact root, called with values
///      instead of the shared process environment.
contract FounderVestingHarness is DeployFounderVesting, ArtifactRootBase {
    function grant(Grant memory g, bool fund) external returns (address) {
        return _grant(Signers.fromKey("DEPLOYER", 1), g, fund);
    }
}

/// @title  DeployFounderVestingTest
/// @notice The funding run mints into the wallet the first run created. It
///         never creates a second one, and refuses when the record and the
///         run's own values disagree or the grant is already there.
contract DeployFounderVestingTest is Test {
    address internal constant FOUNDER = address(0xF00D);
    address internal constant HIRE = address(0xB0B);
    uint256 internal constant GRANT = 5_000_000 ether;

    FounderVestingHarness internal h;
    MintingDiamondStub internal d;
    string internal record;

    function _init(string memory name) internal {
        vm.warp(1_800_000_000);
        h = new FounderVestingHarness();
        d = new MintingDiamondStub();
        string memory root = string.concat(ARTIFACT_SCRATCH_PREFIX, "founder-vesting/", name);
        h.setArtifactRootOverride(root);
        vm.createDir(string.concat(root, "/anvil"), true);
        record = string.concat(root, "/anvil/vesting-wallets.json");
        if (vm.isFile(record)) vm.removeFile(record);
        vm.writeFile(
            string.concat(root, "/anvil/addresses.json"),
            string.concat('{"diamond":"', vm.toString(address(d)), '"}')
        );
    }

    function _g(address who) internal view returns (DeployFounderVesting.Grant memory g) {
        g.beneficiary = who;
        g.grantVpfi = GRANT;
        g.start = uint64(vm.getBlockTimestamp());
        g.durationSeconds = 1460 days;
        g.cliffSeconds = 365 days;
    }

    function test_TheFundingRunFundsTheWalletThatExists() public {
        _init("funds-existing");
        address w = h.grant(_g(FOUNDER), false);
        uint256 start = VaipakamVestingWallet(payable(w)).start();
        assertEq(d.token().balanceOf(w), 0);

        // Weeks later, with nothing stated: the default start has moved on.
        vm.warp(vm.getBlockTimestamp() + 30 days);
        assertEq(h.grant(_g(FOUNDER), true), w, "no second wallet");
        assertEq(d.token().balanceOf(w), GRANT);
        assertEq(VaipakamVestingWallet(payable(w)).start(), start);
    }

    function test_ASecondFundingRunIsRefused() public {
        _init("funded-twice");
        address w = h.grant(_g(FOUNDER), true);
        vm.expectRevert(bytes("DeployFounderVesting: the recorded wallet already has its grant"));
        h.grant(_g(FOUNDER), true);

        // Also once part of it has been paid out.
        vm.warp(vm.getBlockTimestamp() + 500 days);
        VaipakamVestingWallet(payable(w)).release(address(d.token()));
        assertGt(d.token().balanceOf(FOUNDER), 0);
        vm.expectRevert(bytes("DeployFounderVesting: the recorded wallet already has its grant"));
        h.grant(_g(FOUNDER), true);
    }

    function test_ASmallAmountSentInDoesNotStopTheGrant() public {
        _init("dust");
        address w = h.grant(_g(FOUNDER), false);
        d.token().mint(w, 1);
        h.grant(_g(FOUNDER), true);
        assertEq(d.token().balanceOf(w), GRANT + 1);
    }

    function test_ASecondEmptyWalletIsRefused() public {
        _init("second-empty");
        h.grant(_g(FOUNDER), false);
        vm.expectRevert(
            bytes(
                "DeployFounderVesting: vesting-wallets.json already names a wallet for this beneficiary, so no second one is created -- set CONFIRM_TGE_FUNDING=YES to fund the recorded wallet"
            )
        );
        h.grant(_g(FOUNDER), false);
    }

    function test_ValuesThatAreNotTheRecordedOnesAreRefused() public {
        _init("mismatch");
        h.grant(_g(FOUNDER), false);

        DeployFounderVesting.Grant memory g = _g(FOUNDER);
        g.grantVpfi = GRANT + 1;
        vm.expectRevert(
            bytes("DeployFounderVesting: VESTING_GRANT_VPFI is not the grant recorded for this beneficiary")
        );
        h.grant(g, true);

        g = _g(FOUNDER);
        g.startStated = true;
        g.start += 1;
        vm.expectRevert(bytes("DeployFounderVesting: VESTING_START is not the recorded wallet's start"));
        h.grant(g, true);

        g = _g(FOUNDER);
        g.durationStated = true;
        g.durationSeconds = 730 days;
        vm.expectRevert(bytes("DeployFounderVesting: VESTING_DURATION_DAYS is not the recorded wallet's duration"));
        h.grant(g, true);

        g = _g(FOUNDER);
        g.cliffStated = true;
        g.cliffSeconds = 0;
        vm.expectRevert(bytes("DeployFounderVesting: VESTING_CLIFF_DAYS is not the recorded wallet's cliff"));
        h.grant(g, true);

        // Stated and right: funded.
        g = _g(FOUNDER);
        g.startStated = g.durationStated = g.cliffStated = true;
        h.grant(g, true);
    }

    function test_EachBeneficiaryHasItsOwnEntry() public {
        _init("two-people");
        address a = h.grant(_g(FOUNDER), false);
        address b = h.grant(_g(HIRE), false);
        assertNotEq(a, b);
        assertEq(h.grant(_g(FOUNDER), true), a);
        assertEq(h.grant(_g(HIRE), true), b);
        assertEq(d.token().balanceOf(a), GRANT);
        assertEq(d.token().balanceOf(b), GRANT);
    }

    function test_ARecordedWalletThatNeverLandedIsCreated() public {
        _init("never-landed");
        address w = h.grant(_g(FOUNDER), false);
        vm.etch(w, "");
        address again = h.grant(_g(FOUNDER), false);
        assertNotEq(again, w);
        assertGt(again.code.length, 0);
        assertEq(h.grant(_g(FOUNDER), true), again, "the new wallet is the recorded one");
    }
}
