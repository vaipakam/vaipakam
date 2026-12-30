// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title LibClosing
 * @author Vaipakam Developer Team
 * @notice The one rule for closing a single lane or channel: closing is
 *         counted, also when it is closed already, and an opening names the
 *         closing it ends. So an opening approved for one incident never
 *         ends a later one.
 * @dev The record is its own. No setting (a selector, a peer, a limit) is
 *      read or written here, so setting one again never opens what is closed.
 */
library LibClosing {
    struct Closing {
        /// @dev How many times it has been closed.
        uint64 count;
        bool closed;
    }

    /// @notice There is nothing to open.
    error NotClosed();

    /// @notice It was closed again since the opening was decided.
    error ClosingCountMoved(uint64 expected, uint64 live);

    /// @notice Close, or record one more closing of what is closed already.
    /// @return count The closing an opening must name.
    function close(Closing storage self) internal returns (uint64 count) {
        count = ++self.count;
        self.closed = true;
    }

    /// @notice Open, if `expected` is still the last closing.
    function open(Closing storage self, uint64 expected) internal {
        if (!self.closed) revert NotClosed();
        uint64 live = self.count;
        if (live != expected) revert ClosingCountMoved(expected, live);
        self.closed = false;
    }
}
