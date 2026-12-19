// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// Vault-only limits. The last 24 spends are shared by every borrowing of
/// the owner with this collateral, including revoked and expired instructions.
library LibRefill {
    struct Limits {
        uint128 trigger;
        uint128 target;
        uint128 keep;
        uint128 maximum;
        uint128 daily;
        uint64 expires;
    }

    struct Policy {
        Limits limits;
        uint64 lockCount;
        uint64 version;
        uint64 next;
        address vault;
    }

    struct Spend {
        uint128 amount;
        uint64 at;
    }

    struct Budget {
        uint128 daily;
        uint128 keep;
        uint256 grants;
        uint8 cursor;
        Spend[24] history;
    }

    bytes32 internal constant SLOT = keccak256("vaipakam.storage.Refill.v1");

    /// Append-only. The storage guard records both mapping keys and value layouts.
    struct Layout {
        mapping(uint256 => Policy) policies;
        mapping(address => mapping(address => Budget)) budgets;
    }

    function layout() private pure returns (Layout storage l) {
        bytes32 position = SLOT;
        assembly ("memory-safe") { l.slot := position }
    }

    function policy(uint256 id) internal view returns (Policy storage p) {
        return layout().policies[id];
    }

    function budget(address owner, address token) internal view returns (Budget storage b) {
        return layout().budgets[owner][token];
    }

    function usage(Budget storage b) internal view returns (uint256 spent, uint64 earliest, bool full) {
        for (uint256 i; i < 24; ++i) {
            Spend memory entry = b.history[i];
            uint64 end = entry.at + 1 days;
            if (entry.amount == 0 || end <= block.timestamp) continue;
            spent += entry.amount;
            if (earliest == 0 || end < earliest) earliest = end;
            if (i == b.cursor) full = true;
        }
    }

    function record(Budget storage b, uint128 amount) internal {
        b.history[b.cursor] = Spend(amount, uint64(block.timestamp));
        b.cursor = (b.cursor + 1) % 24;
    }
}
