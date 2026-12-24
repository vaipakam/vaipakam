// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {LibNumeraireValue} from "../src/libraries/LibNumeraireValue.sol";
import {LibPriceGuard} from "../src/libraries/LibPriceGuard.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";

/// @dev Exposes the two decimals reads every caller now goes through.
contract DecimalsReadHarness {
    function tokenDecimals(address token) external view returns (bool ok, uint8 d) {
        return LibNumeraireValue.tryTokenDecimals(token);
    }

    function feedDecimals(address feed) external view returns (bool ok, uint256 d) {
        return LibPriceGuard.venueReadWord(feed, abi.encodeWithSignature("decimals()"), 8);
    }
}

/// @notice #4497 — a `decimals()` answer above 255 cannot be decoded as a
///         uint8, and a typed `try ... returns (uint8)` reverts on it
///         uncaught. Every token and feed decimals read (the metrics token
///         view, the fee entitlement and interaction reward valuations, the
///         VPFI discount quote) now goes through these two reads, which
///         answer not-ok instead of reverting.
contract DecimalsWordRangeTest is Test {
    DecimalsReadHarness internal h;
    ERC20Mock internal token;

    function setUp() public {
        h = new DecimalsReadHarness();
        token = new ERC20Mock("T", "T", 18);
    }

    function test_tokenDecimalsAbove255ReadsNotOk() public {
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), abi.encode(uint256(256)));
        (bool ok, uint8 d) = h.tokenDecimals(address(token));
        assertFalse(ok);
        assertEq(d, 0);
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), abi.encode(type(uint256).max));
        (ok,) = h.tokenDecimals(address(token));
        assertFalse(ok);
    }

    function test_tokenDecimalsInRangeReads() public view {
        (bool ok, uint8 d) = h.tokenDecimals(address(token));
        assertTrue(ok);
        assertEq(d, 18);
    }

    function test_tokenDecimalsShortOrRevertingReadsNotOk() public {
        vm.mockCall(address(token), abi.encodeWithSignature("decimals()"), hex"01");
        (bool ok,) = h.tokenDecimals(address(token));
        assertFalse(ok, "short answer");
        vm.mockCallRevert(address(token), abi.encodeWithSignature("decimals()"), "");
        (ok,) = h.tokenDecimals(address(token));
        assertFalse(ok, "revert");
    }

    function test_feedDecimalsAbove255ReadsNotOk() public {
        address feed = makeAddr("feed");
        vm.etch(feed, hex"00");
        vm.mockCall(feed, abi.encodeWithSignature("decimals()"), abi.encode(uint256(256)));
        (bool ok,) = h.feedDecimals(feed);
        assertFalse(ok);
        vm.mockCall(feed, abi.encodeWithSignature("decimals()"), abi.encode(uint256(8)));
        uint256 d;
        (ok, d) = h.feedDecimals(feed);
        assertTrue(ok);
        assertEq(d, 8);
    }
}
