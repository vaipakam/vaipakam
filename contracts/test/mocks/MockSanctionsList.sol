// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IPlatformSanctionsList} from "../../src/interfaces/ISanctionsList.sol";

/**
 * @title MockSanctionsList
 * @notice Scriptable Chainalysis-style sanctions oracle for Phase 4.3
 *         tests. Lets a test flag or clear addresses individually, or
 *         force the read to revert (simulates infrastructure outage)
 *         to verify the fail-open semantics in the wrapper.
 */
contract MockSanctionsList is IPlatformSanctionsList {
    mapping(address => bool) public flagged;
    bool public revertOnRead;
    /// @dev Per-address outage: the read reverts for these addresses only,
    ///      while others still resolve — lets a test model an oracle that is
    ///      unreachable for one address but authoritative for another (#1123
    ///      recovery-source-outage vs direct-flag path, Codex #1126 r4 P2).
    mapping(address => bool) public revertFor;

    function setFlagged(address who, bool isFlagged) external {
        flagged[who] = isFlagged;
    }

    function setRevertOnRead(bool v) external {
        revertOnRead = v;
    }

    function setRevertFor(address who, bool v) external {
        revertFor[who] = v;
    }

    /// @dev A second screen beside the own list (PLT-067): its flags, and an
    ///      outage of its own. `listedByOwnList` never reads either.
    mapping(address => bool) public secondFlagged;
    bool public secondReverts;

    function setSecondFlagged(address who, bool isFlagged) external {
        secondFlagged[who] = isFlagged;
    }

    function setSecondReverts(bool v) external {
        secondReverts = v;
    }

    /// @dev The second screen cannot be read for this address only.
    mapping(address => bool) public secondRevertFor;

    function setSecondRevertFor(address who, bool v) external {
        secondRevertFor[who] = v;
    }

    /// @dev How the list answers either question: 0 a proper answer, 1 nothing,
    ///      2 a short word, 3 a word that is no boolean, 4 two words, 5 burning
    ///      all the gas it is given.
    uint8 public answerShape;

    function setAnswerShape(uint8 shape) external {
        answerShape = shape;
    }

    function _shaped() private view {
        uint8 shape = answerShape;
        if (shape == 0) return;
        if (shape == 5) while (true) {}
        assembly ("memory-safe") {
            let p := mload(0x40)
            mstore(p, 0)
            mstore(add(p, 0x20), 0)
            switch shape
            case 1 { return(p, 0) }
            case 2 { return(p, 31) }
            case 3 { mstore(p, 2) return(p, 32) }
            default { return(p, 64) }
        }
    }

    function isSanctioned(address addr) external view returns (bool) {
        _shaped();
        if (_own(addr)) return true;
        if (secondReverts || secondRevertFor[addr]) revert("second-screen-outage");
        return secondFlagged[addr];
    }

    function listedByOwnList(address addr) external view returns (bool) {
        _shaped();
        return _own(addr);
    }

    function _own(address addr) private view returns (bool) {
        if (revertOnRead || revertFor[addr]) revert("oracle-outage");
        return flagged[addr];
    }
}
