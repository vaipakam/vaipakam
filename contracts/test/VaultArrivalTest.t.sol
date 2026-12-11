// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibVaultArrival} from "../src/libraries/LibVaultArrival.sol";

/// @dev Runs LibVaultArrival in its own storage, so the vault check can be
///      driven without a Diamond. Only the refusals are exercised here: they
///      happen before any token moves or any record is written. The arrival
///      itself (push and record into a real vault) is covered by the suites
///      of every route that now uses it.
contract VaultArrivalHarness {
    function setVault(address owner, address vault) external {
        LibVaipakam.storageSlot().userVaipakamVaults[owner] = vault;
    }

    function heldExact(address owner, address vault, address asset, uint256 amount) external {
        LibVaultArrival.heldExact(owner, vault, asset, amount);
    }

    function heldMeasured(address owner, address vault, address asset, uint256 amount) external returns (uint256) {
        return LibVaultArrival.heldMeasured(owner, vault, asset, amount);
    }

    function freeExact(address owner, address vault, address asset, uint256 amount) external {
        LibVaultArrival.freeExact(owner, vault, asset, amount);
    }

    function heldPulledExact(address payer, address owner, address vault, address asset, uint256 amount) external {
        LibVaultArrival.heldPulledExact(payer, owner, vault, asset, amount);
    }

    function heldNFT(address owner, address vault, address asset, uint256 tokenId, bool is721) external {
        LibVaultArrival.heldNFT(owner, vault, asset, tokenId, 1, is721);
    }
}

/// @notice #2624 — an arrival into a vault refuses a vault that is not the
///         named owner's own, so the asset and the tracked holding can never
///         name different accounts.
contract VaultArrivalTest is Test {
    VaultArrivalHarness internal h;
    ERC20Mock internal token;
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant ALICE_VAULT = address(0xAAA1);
    address internal constant BOB_VAULT = address(0xBBB1);

    function setUp() public {
        h = new VaultArrivalHarness();
        token = new ERC20Mock("T", "T", 18);
        h.setVault(ALICE, ALICE_VAULT);
        h.setVault(BOB, BOB_VAULT);
        token.mint(address(h), 100 ether);
    }

    function _notOwners(address owner, address vault) internal {
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.VaultArrivalNotOwnersVault.selector, owner, vault));
    }

    function testAnArrivalIntoAnotherOwnersVaultIsRefusedAndMovesNothing() public {
        _notOwners(ALICE, BOB_VAULT);
        h.heldExact(ALICE, BOB_VAULT, address(token), 1 ether);
        _notOwners(ALICE, BOB_VAULT);
        h.heldMeasured(ALICE, BOB_VAULT, address(token), 1 ether);
        _notOwners(ALICE, BOB_VAULT);
        h.freeExact(ALICE, BOB_VAULT, address(token), 1 ether);
        _notOwners(ALICE, BOB_VAULT);
        h.heldPulledExact(address(this), ALICE, BOB_VAULT, address(token), 1 ether);
        _notOwners(ALICE, BOB_VAULT);
        h.heldNFT(ALICE, BOB_VAULT, address(token), 7, true);
        assertEq(token.balanceOf(BOB_VAULT), 0);
        assertEq(token.balanceOf(address(h)), 100 ether);
    }

    function testAnArrivalForAnOwnerWithNoVaultOrNoOwnerIsRefused() public {
        address carol = address(0xCA201);
        _notOwners(carol, ALICE_VAULT);
        h.heldExact(carol, ALICE_VAULT, address(token), 1 ether);
        _notOwners(address(0), address(0));
        h.heldExact(address(0), address(0), address(token), 1 ether);
    }

    function testAZeroArrivalIsANoOpAndChecksNothing() public {
        h.heldExact(ALICE, BOB_VAULT, address(token), 0);
        assertEq(h.heldMeasured(ALICE, BOB_VAULT, address(token), 0), 0);
        h.freeExact(ALICE, BOB_VAULT, address(token), 0);
        h.heldPulledExact(address(this), ALICE, BOB_VAULT, address(token), 0);
        assertEq(token.balanceOf(BOB_VAULT), 0);
    }
}
