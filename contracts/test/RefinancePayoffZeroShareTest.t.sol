// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibRefinancePayoff} from "../src/libraries/LibRefinancePayoff.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";

/// @dev Runs the library over its own storage.
contract ZeroSharePullHost {
    function seed(uint256 offerId, address signer) external {
        LibVaipakam.RefinancePayoffPermit storage p = LibVaipakam.storageSlot().refinancePayoffPermit[offerId];
        p.signer = signer;
        p.signature = hex"01";
        p.maxAmount = 1 ether;
        p.deadline = block.timestamp + 1;
    }

    function pull(uint256 offerId, address holder, uint256 amount) external {
        LibRefinancePayoff.pull(1, offerId, holder, address(0xA55E7), amount);
    }

    function signerOf(uint256 offerId) external view returns (address) {
        return LibVaipakam.storageSlot().refinancePayoffPermit[offerId].signer;
    }
}

/**
 * @title  RefinancePayoffZeroShareTest
 * @notice A refinance that asks the wallet for nothing discards the payoff
 *         permit its request carried, and says so once.
 */
contract RefinancePayoffZeroShareTest is Test {
    uint256 internal constant OFFER = 7;
    ZeroSharePullHost internal host;
    address internal holder = makeAddr("holder");

    function setUp() public {
        host = new ZeroSharePullHost();
    }

    function test_zeroShare_statesTheDiscardedPermitOnce() public {
        host.seed(OFFER, holder);
        vm.expectEmit(true, true, true, true, address(host));
        emit LibRefinancePayoff.RefinancePayoffPermitCleared(OFFER, holder);
        host.pull(OFFER, holder, 0);
        assertEq(host.signerOf(OFFER), address(0), "the permit is gone");

        vm.recordLogs();
        host.pull(OFFER, holder, 0);
        assertEq(vm.getRecordedLogs().length, 0, "nothing stored, nothing said");
    }

    function test_zeroShare_withoutAPermit_isNotRefused() public {
        vm.recordLogs();
        host.pull(OFFER, holder, 0);
        assertEq(vm.getRecordedLogs().length, 0);
    }
}
