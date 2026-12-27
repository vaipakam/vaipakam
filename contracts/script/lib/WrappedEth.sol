// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {Deployments} from "./Deployments.sol";
import {GasTokenPrice} from "./GasTokenPrice.sol";

/**
 * @title  WrappedEth
 * @notice The one token per network that the price guard may price as ETH,
 *         read from the reviewed `deployments/network-gas.json` (its
 *         `wrappedEth` field).
 *
 * @dev    The guard prices whatever address its Weth entry holds from the
 *         ETH/USD feed, so the expected address must come from somewhere else
 *         than the guard. The set-up steps refuse any other address here
 *         ({requireListed}), and the launch check declares this one
 *         ({declared}).
 */
library WrappedEth {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice The reviewed address for `chainId`; zero when it has no row.
    function listed(uint256 chainId) internal view returns (address) {
        string memory json = VM.readFile(string.concat(VM.projectRoot(), "/", GasTokenPrice.FILE));
        string memory at = string.concat("$.networks['", VM.toString(chainId), "']");
        if (!VM.keyExistsJson(json, at)) return address(0);
        return VM.parseJsonAddress(json, string.concat(at, ".wrappedEth"));
    }

    /// @notice What this network's launch declares. Local anvil has no reviewed
    ///         row and declares its deployment record's `.weth`. Zero means not
    ///         declared, which a production launch refuses.
    function declared() internal view returns (address) {
        return block.chainid == 31337 ? Deployments.readWethOptional() : listed(block.chainid);
    }

    /// @notice Refuse a WETH that is not this network's reviewed one. A missing
    ///         address and a network without a row are left to the caller's own
    ///         rules and to the launch check.
    function requireListed(address weth) internal view {
        address want = listed(block.chainid);
        if (weth == address(0) || want == address(0) || weth == want) return;
        revert(
            string.concat(
                "WETH ", VM.toString(weth), " is not this network's wrappedEth in ", GasTokenPrice.FILE, " (",
                VM.toString(want), "): the price guard would price it as ETH"
            )
        );
    }
}
