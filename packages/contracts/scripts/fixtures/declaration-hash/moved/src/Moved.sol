// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {LibBound} from "./Lib.sol";

// moved, with what it names
abstract contract Guarded {
    using LibBound for uint256;

    address internal owner;
    uint256 internal constant STEP = 1;

    modifier onlyOwner() {
        require(msg.sender == owner);
        _;
    }

    function _open() internal view virtual returns (bool) {
        return true;
    }

    function isOpen() external view returns (bool) {
        return _open();
    }

    function authorize(address next) external onlyOwner {
        owner = next;
    }

    function step(uint256 x) external pure returns (uint256) {
        return x + STEP;
    }

    function bound(uint256 x) external pure returns (uint256) {
        return x.capped();
    }

    function plain(uint256 x) external pure returns (uint256) {
        return x * 2;
    }
}

contract Facet is Guarded {}
