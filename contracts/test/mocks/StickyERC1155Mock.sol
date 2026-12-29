// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ERC1155Mock} from "./ERC1155Mock.sol";

/**
 * @title  StickyERC1155Mock
 * @notice An ERC-1155 that can be told, per holder, how to misbehave when units
 *         leave that holder, and to refuse the withdrawal of an approval. A
 *         suite etches this code over an ordinary mock's address and sets the
 *         modes on a listing locker.
 */
contract StickyERC1155Mock is ERC1155Mock {
    enum Mode {
        Normal,
        Refuse, // reverts
        Burn, //   uses all the gas it is given
        Lie, //    says yes and moves nothing
        Part, //   says yes and moves one unit
        CallBack // calls `hook` first, then moves
    }

    error Sticky(address from);

    mapping(address from => Mode) public modeOf;
    bool public approvalStuck;
    address public hookTarget;
    bytes public hookData;
    uint256 public hookCalls;
    bool public hookOk;
    bytes public hookRet;

    function setMode(address from, Mode mode) external {
        modeOf[from] = mode;
    }

    function setApprovalStuck(bool stuck) external {
        approvalStuck = stuck;
    }

    function setHook(address target, bytes calldata data) external {
        hookTarget = target;
        hookData = data;
    }

    function setApprovalForAll(address operator, bool approved) public override {
        if (approvalStuck && !approved) revert Sticky(msg.sender);
        super.setApprovalForAll(operator, approved);
    }

    function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes memory data) public override {
        Mode mode = modeOf[from];
        if (mode == Mode.Refuse) revert Sticky(from);
        if (mode == Mode.Burn) {
            // slither-disable-next-line assembly
            assembly ("memory-safe") {
                invalid()
            }
        }
        if (mode == Mode.Lie) return;
        if (mode == Mode.Part) amount = 1;
        if (mode == Mode.CallBack) {
            ++hookCalls;
            (hookOk, hookRet) = hookTarget.call(hookData);
        }
        super.safeTransferFrom(from, to, id, amount, data);
    }
}
