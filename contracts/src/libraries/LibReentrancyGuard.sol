// src/libraries/LibReentrancyGuard.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTierRecord} from "./LibTierRecord.sol";

/**
 * @title LibReentrancyGuard
 * @notice Diamond-safe reentrancy guard using ERC-7201 namespaced storage.
 * @dev Replaces OpenZeppelin's ReentrancyGuard inheritance which stores `_status`
 *      in ordinary slot 0, causing storage collisions across facets in a diamond proxy.
 *      Storage position is derived from keccak256("vaipakam.storage.ReentrancyGuard").
 */
library LibReentrancyGuard {
    /// @dev ERC-7201 namespaced storage slot.
    ///      keccak256(abi.encode(uint256(keccak256("vaipakam.storage.ReentrancyGuard")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant REENTRANCY_GUARD_STORAGE_POSITION =
        0x04ba3822bc69a2ad3e1ccb8944f5c7cebff98e1206031ba7be7244e7e3f82700;

    uint256 private constant NOT_ENTERED = 1;
    uint256 private constant ENTERED = 2;

    /// @dev APPEND-ONLY POST-LAUNCH. New fields go at the end; never reorder,
    ///      rename, or change types of existing fields on live diamonds.
    struct ReentrancyGuardStorage {
        uint256 status;
    }

    error ReentrancyGuardReentrantCall();
    /// @notice No party can be named for this step: none is running from its
    ///         own entry, one was named already, or `party` is zero (#4973).
    error ActorNotNameable(address party);

    /// @dev #3710 — transient slot holding the caller of the guarded action in
    ///      progress (its outer `msg.sender`), for the position-token wait:
    ///      a value-out paid to the caller's own position is the holder's own
    ///      move. keccak256("vaipakam.transient.ReentrancyGuard.actor").
    bytes32 private constant ACTOR_SLOT = 0xf8496088446cacb3980d684e6d5f00cd30dd33f4373c79847f5a3545acad0fb5;

    function _storage() private pure returns (ReentrancyGuardStorage storage rs) {
        bytes32 position = REENTRANCY_GUARD_STORAGE_POSITION;
        assembly {
            rs.slot := position
        }
    }

    function _enter() internal {
        ReentrancyGuardStorage storage rs = _storage();
        // On first access, status is 0 (uninitialized). Treat 0 as NOT_ENTERED.
        if (rs.status == ENTERED) revert ReentrancyGuardReentrantCall();
        rs.status = ENTERED;
        bytes32 slot = ACTOR_SLOT;
        // #4009: the entry's first calldata word, keyed by its caller, so
        // {entrySelector} can tell a close-out entry's reads apart. Keyed by
        // the caller's address rather than a second hashed slot, so every
        // guarded entry of every facet pays a few bytes, not a 32-byte slot
        // constant (several facets sit within bytes of EIP-170). No hashed
        // slot in the Diamond can equal a 20-byte address. {_exit}
        // clears both.
        assembly ("memory-safe") {
            tstore(slot, caller())
            tstore(caller(), calldataload(0))
        }
    }

    /// @dev Ends the guarded action. Users whose VPFI tier record changed
    ///      during it were queued by {LibTierRecord}; their tier is pushed to
    ///      the mirrors here, once each, while the guard is still held, so
    ///      no cross-chain call ever runs with the guard down (#1820).
    function _exit() internal {
        LibTierRecord.flushIfPending();
        _storage().status = NOT_ENTERED;
        bytes32 slot = ACTOR_SLOT;
        assembly ("memory-safe") {
            tstore(slot, 0)
            tstore(caller(), 0)
        }
    }

    /// @dev #3710 — the caller of the guarded action in progress, or 0 when
    ///      none is (an unguarded entry, such as a permissionless executor).
    function actor() internal view returns (address a) {
        bytes32 slot = ACTOR_SLOT;
        assembly ("memory-safe") {
            a := tload(slot)
        }
    }

    /// @notice Whether the guarded step running now was sent by `user` itself:
    ///         `user` is its {actor} and was not named by {actFor}, so a step
    ///         someone else sent on `user`'s signature is not one.
    function isOwnStepOf(address user) internal view returns (bool) {
        if (user == address(0) || user != actor()) return false;
        uint256 word;
        assembly ("memory-safe") {
            word := tload(user)
        }
        // {actFor} fills the low 28 bytes of the party's word with ones.
        return word << 32 != type(uint256).max << 32;
    }

    /// @notice #4973 — name `party` as who the guarded step running now acts
    ///         for. From here on {actor} is `party`, so every record of the
    ///         step reads as if `party` had sent it itself.
    /// @dev    Called by the guarded entry itself, once, after it has checked
    ///         `party`'s authority for the step. The entry's selector goes
    ///         over with it, so {entrySelector} keeps its answer. A second
    ///         naming in one step is refused: the word kept for the actor is
    ///         no longer the calldata word {_enter} wrote. The callers are a
    ///         closed list (`check-holder-step-reasons.mjs`).
    function actFor(address party) internal {
        bytes32 slot = ACTOR_SLOT;
        bool open;
        assembly ("memory-safe") {
            open := and(eq(tload(slot), caller()), eq(tload(caller()), calldataload(0)))
        }
        if (!open || party == address(0)) revert ActorNotNameable(party);
        assembly ("memory-safe") {
            tstore(party, or(calldataload(0), shr(32, not(0))))
            tstore(slot, party)
        }
    }

    /// @notice The selector of the outermost guarded entry running now, or
    ///         zero outside one (#4009): read under the actor, so it ends
    ///         when the actor is cleared on exit.
    function entrySelector() internal view returns (bytes4 sel) {
        bytes32 slot = ACTOR_SLOT;
        assembly ("memory-safe") {
            let a := tload(slot)
            if a { sel := shl(224, shr(224, tload(a))) }
        }
    }

    /// @dev Whether a guarded action is in progress.
    function entered() internal view returns (bool) {
        return _storage().status == ENTERED;
    }
}

/**
 * @dev Thin abstract contract providing the nonReentrant modifier
 *      backed by LibReentrancyGuard's namespaced storage. Has zero state
 *      variables, so it's safe to inherit in diamond facets without
 *      storage collisions.
 */
abstract contract DiamondReentrancyGuard {
    modifier nonReentrant() {
        LibReentrancyGuard._enter();
        _;
        LibReentrancyGuard._exit();
    }

    /// @dev For a step that only records a price or a depth and that anyone
    ///      may call. While another guarded step runs it does nothing and
    ///      returns: the figures of that moment may rest on one source alone
    ///      or be moved by the step itself, so they must not become a record,
    ///      and a revert would let the call undo the step around it. A
    ///      function that answers a value answers its default then.
    modifier onlyBetweenSteps() {
        if (!LibReentrancyGuard.entered()) {
            LibReentrancyGuard._enter();
            _;
            LibReentrancyGuard._exit();
        }
    }
}
