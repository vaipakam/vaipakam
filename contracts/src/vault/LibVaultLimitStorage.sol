// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibOutflowRule} from "../libraries/LibOutflowRule.sol";

/**
 * @title  LibVaultLimitStorage
 * @author Vaipakam Developer Team
 * @notice #4230 — a vault's own line of the withdrawal limit (VLT-730): its
 *         24-hour window, its room per asset, its NFT count and the
 *         withdrawals that wait.
 * @dev    Lives in each vault's OWN storage at an ERC-7201 namespace, written
 *         ONLY by `VaultLimit`, the code every vault delegatecalls for it. A
 *         change of the vault's code keeps it whole (VLT-704). APPEND-ONLY.
 */
library LibVaultLimitStorage {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.limit.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0xf13d14330b30b20b77e11c200e9ce58af877d395b36b7e2b379cc6d230bd3b00;

    uint8 internal constant ROW_NONE = 0;
    uint8 internal constant ROW_WAITING = 1;
    uint8 internal constant ROW_PAID = 2;
    uint8 internal constant ROW_ENDED = 3;

    /// @notice One withdrawal that waits. `wait` runs from `askedAt`; the
    ///         account's delay, where raised since, runs from there too.
    ///         `recorded` is its value when asked, in whole units. `lockCount`
    ///         is the account's number of locks when it was asked: a later
    ///         lock ends it. `reason` is why this line held it
    ///         (`LibOutflowRule.REASON_*`, 0 = it did not). `lastWait` is the
    ///         settings' longest further wait when it was asked, which no
    ///         later change moves, and `pausedTotal` the paused time on record
    ///         then ({PauseRecord}): together they give its last date.
    struct Row {
        uint8 state;
        bool erc20;
        uint8 reason;
        uint32 wait;
        uint32 lastWait;
        uint64 askedAt;
        uint64 lockCount;
        address asset;
        uint64 pausedTotal;
        address recipient;
        uint128 recorded;
        uint256 tokenId;
        uint256 amount;
    }

    struct Layout {
        LibOutflowRule.Line line;
        /// @dev By the platform's number of the row, one number for both lines.
        mapping(uint256 id => Row) rows;
        /// @dev How many rows wait, and the number of locks up to which that
        ///      count and the line's reservation were brought: a lock ends
        ///      every row at once, and the figures follow on the next write.
        uint32 open;
        uint64 lockCount;
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }
}
