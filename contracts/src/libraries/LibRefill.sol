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

    function policy(uint256 id) internal pure returns (Policy storage p) {
        bytes32 slot = keccak256(abi.encode("vaipakam.refill.policy.v1", id));
        assembly ("memory-safe") { p.slot := slot }
    }

    function budget(address owner, address token) internal pure returns (Budget storage b) {
        bytes32 slot = keccak256(abi.encode("vaipakam.refill.budget.v1", owner, token));
        assembly ("memory-safe") { b.slot := slot }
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
