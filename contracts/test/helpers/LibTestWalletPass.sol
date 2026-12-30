// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {LibWalletPayAuth} from "../../src/libraries/LibWalletPayAuth.sol";

/// @dev Runs AS the Diamond for one call: writes the payment permission, then
///      makes the call through the Diamond's own code. The permission lives in
///      transient storage, which does not outlast one call of a test, so the
///      two must share a call.
contract WalletPassRunner {
    /// @dev Where {LibTestWalletPass} keeps the Diamond's code meanwhile.
    address internal constant REAL = address(uint160(uint256(keccak256("LibTestWalletPass.real"))));

    struct Pass {
        bool recovery;
        address account;
        uint8 kind;
        address asset;
        uint256 tokenId;
        uint256 amount;
    }

    /// @notice Permit `p`, then run `calls` in order as the Diamond; the last
    ///         answer comes back. A revert bubbles.
    function runWithPass(Pass calldata p, bytes[] calldata calls) external returns (bytes memory ret) {
        if (p.recovery) LibWalletPayAuth.authorizeRecovery(p.account, p.kind, p.asset, p.tokenId, p.amount);
        else LibWalletPayAuth.authorizeCounted(p.account, p.kind, p.asset, p.tokenId, p.amount, 0);
        for (uint256 i; i < calls.length; ++i) {
            bool ok;
            (ok, ret) = address(this).call(calls[i]);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
    }

    fallback() external payable {
        address real = REAL;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), real, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }

    receive() external payable {}
}

/// @title  LibTestWalletPass
/// @notice A fixture that calls the payment host itself, for a class that
///         needs the withdrawal limit's one-use permission, gets the
///         permission here in the same call. Only for such fixtures: a test
///         that drives a real step gets it from that step.
library LibTestWalletPass {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant REAL = address(uint160(uint256(keccak256("LibTestWalletPass.real"))));

    /// @notice Run `data` as the Diamond with one permission in force. The
    ///         caller is pranked as the Diamond, as for the host itself.
    function run(address diamond, WalletPassRunner.Pass memory p, bytes memory data) internal returns (bytes memory) {
        bytes[] memory calls = new bytes[](1);
        calls[0] = data;
        return run(diamond, p, calls);
    }

    function run(address diamond, WalletPassRunner.Pass memory p, bytes[] memory calls)
        internal
        returns (bytes memory ret)
    {
        bytes memory code = diamond.code;
        VM.etch(REAL, code);
        VM.etch(diamond, type(WalletPassRunner).runtimeCode);
        ret = WalletPassRunner(payable(diamond)).runWithPass(p, calls);
        VM.etch(diamond, code);
    }
}
