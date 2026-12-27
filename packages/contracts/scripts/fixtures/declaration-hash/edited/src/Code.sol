// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.29;

import {LibY as X} from "./Lib.sol";
import {LibX, LibLoop, LibBound} from "./Lib.sol";
import {IFeed, IQuiet, LibCopied, Outside} from "./vendor/Copied.sol";

abstract contract Guarded {
    using LibBound for uint256;

    address internal owner;
    uint256 internal constant STEP = 2;

    modifier onlyOwner() {
        require(msg.sender == owner, "owner");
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

contract One is Guarded {
    function _open() internal view override returns (bool) {
        return super._open() && owner != address(0);
    }
}

contract Two is Guarded {}

contract Three {
    address internal owner;

    modifier onlyOwner() {
        require(tx.origin == owner);
        _;
    }

    function authorize(address next) external onlyOwner {
        owner = next;
    }
}

contract Four {
    function named(uint256 x) external pure returns (uint256) {
        return LibX.f(x);
    }

    function renamed(uint256 x) external pure returns (uint256) {
        return X.f(x);
    }

    function loops(uint256 x) external pure returns (bool) {
        return LibLoop.even(x);
    }
}

interface ILimited {
    function cap() external view returns (uint256);
}

abstract contract Limited is ILimited {
    function limit() external view virtual returns (uint256);

    function twice() external view returns (uint256) {
        return this.limit() * 2;
    }

    function half() external view returns (uint256) {
        return this.cap() / 2;
    }
}

contract Small is Limited {
    uint256 public constant override limit = 7;
    uint256 public constant override cap = 7;
}

contract Large is Limited {
    uint256 public constant override limit = 6;

    function cap() external pure override returns (uint256) {
        return 6;
    }
}

contract Uses {
    IFeed internal feed;

    function typed() external view returns (IFeed) {
        return feed;
    }

    function called() external view returns (uint256) {
        return feed.read();
    }

    function field() external view returns (uint256) {
        return LibCopied.row().amount;
    }

    function byLibrary(uint256 x) external pure returns (uint256) {
        return LibCopied.twice(x);
    }

    function quiet(IQuiet q) external view returns (uint256) {
        return q.still();
    }
}

contract Inherits is Outside {
    function _seen() internal pure override returns (uint256) {
        return 3;
    }

    function other() external pure returns (uint256) {
        return 4;
    }
}
