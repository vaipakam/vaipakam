// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

library LibX {
    function f(uint256 x) internal pure returns (uint256) {
        return x + 7;
    }
}

library LibY {
    function f(uint256 x) internal pure returns (uint256) {
        return x + 9;
    }
}

contract Both {
    function chain(uint256 x) external pure returns (uint256) {
        return LibX.f(LibY.f(x));
    }
}

library LibBound {
    function capped(uint256 x) internal pure returns (uint256) {
        return x > 100 ? 100 : x;
    }
}

library LibLoop {
    function even(uint256 x) internal pure returns (bool) {
        return x == 0 || odd(x - 1);
    }

    function odd(uint256 x) internal pure returns (bool) {
        return x != 0 && even(x - 1);
    }
}

library LibStore {
    struct Row {
        uint256 id;
    }

    struct Big {
        // the first
        uint256 a;
        uint256 b; // beside b
        mapping(uint256 => Row) rows;
        /// @dev about d
        uint256 d;
        uint256 e;
    }
}
