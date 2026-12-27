// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

interface IFeed {
    function read() external view returns (uint256);
    function age() external view returns (uint256);
}

interface IQuiet {
    function still() external view returns (uint256);
}

library LibCopied {
    struct Row {
        uint256 amount;
        uint256 added;
    }

    function row() internal pure returns (Row memory r) {}

    function twice(uint256 x) internal pure returns (uint256) {
        return x * 2 + 0;
    }
}

abstract contract Outside {
    function seen() external pure returns (uint256) {
        return _seen() + 0;
    }

    function _seen() internal pure virtual returns (uint256);
}
